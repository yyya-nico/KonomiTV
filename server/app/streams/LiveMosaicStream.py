from __future__ import annotations

import asyncio
import sys
from collections import deque
from collections.abc import AsyncGenerator
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import ClassVar, Literal
from uuid import uuid4

import aiohttp

from app import logging
from app.constants import LIBRARY_PATH
from app.models.Channel import Channel
from app.streams.LiveMosaicAudio import LiveMosaicAudio
from app.streams.LiveTSInput import OpenMosaicTSInput, UsesMirakurunLiveInput


MosaicQuality = Literal['720p', '1080p']
MosaicClient = asyncio.Queue[bytes | None]

# TS の到着やデコーダー出力には短い偏りがあるため、約270ms分そろえてから順番に表示する
TILE_BUFFER_START_FRAMES = 8
TILE_BUFFER_MAX_FRAMES = 16


@dataclass
class MosaicTile:
    """ 合成器へ供給する枠の位置と、再生待ちのフレームを保持する。 """

    x: int
    y: int
    frames: deque[bytes] = field(default_factory=lambda: deque(maxlen=TILE_BUFFER_MAX_FRAMES))
    last_frame: bytes | None = None
    updated_at: float = 0.0
    repeated_frames: int = 0
    dropped_frames: int = 0

    def pushFrame(self, frame: bytes, now: float) -> None:
        """
        デコーダーが生成したフレームを出力順にキューへ積む。

        Args:
            frame (bytes): NV12 フレーム
            now (float): 単調増加時計でのデコード時刻

        Returns:
            None
        """

        # 遅延が積み上がらないよう、バッファが一杯の場合は最古のフレームから落とす
        if len(self.frames) == TILE_BUFFER_MAX_FRAMES:
            self.dropped_frames += 1
        self.frames.append(frame)
        self.updated_at = now

    def nextFrame(self, now: float, timeout: float) -> bytes | None:
        """
        一定周期で描画する次のフレームを取り出す。

        Args:
            now (float): 単調増加時計での読み出し時刻
            timeout (float): 映像を保持できる最終デコードからの秒数

        Returns:
            bytes | None: 描画するフレーム。黒枠を表示する場合は None
        """

        # 放送休止・入力断では待機キューに残った古い映像も表示しない
        if now - self.updated_at > timeout:
            self.resetFrames()
            return None

        # 初回・復旧時にだけ先読みし、再生中の短い入力揺れには最後のフレームを使う
        if self.last_frame is None and len(self.frames) < TILE_BUFFER_START_FRAMES:
            return None
        if self.frames:
            self.last_frame = self.frames.popleft()
        else:
            self.repeated_frames += 1
        return self.last_frame

    def resetFrames(self) -> None:
        """
        受信を再開した際に古い映像を出さないようにする。

        Args:
            なし

        Returns:
            None
        """

        self.frames.clear()
        self.last_frame = None
        self.updated_at = 0.0


async def StopFFmpeg(process: asyncio.subprocess.Process) -> None:
    """
    FFmpeg を終了し、パイプに残ったデータを回収する。

    Args:
        process (asyncio.subprocess.Process): 読み書きタスクを停止した後の FFmpeg プロセス

    Returns:
        None
    """

    # stdout のバッファが一杯のまま wait() すると終了を待ち続ける場合があるため、パイプも読み切る
    if process.returncode is None:
        with suppress(ProcessLookupError):
            process.kill()
    await process.communicate()


async def StartFFmpeg(
    options: list[str], *, use_stdin: bool = False, log_stderr: bool = False, limit: int = 65536,
) -> asyncio.subprocess.Process:
    """
    FFmpeg を起動し、起動とキャンセルが重なった場合も生成したプロセスを回収する。

    Args:
        options (list[str]): FFmpeg のコマンドライン引数
        use_stdin (bool): 標準入力に放送 TS を流すか
        log_stderr (bool): 標準エラー出力をパイプで読むか
        limit (int): 標準出力と標準エラー出力の読み取りバッファの上限

    Returns:
        asyncio.subprocess.Process: 呼び出し元が StopFFmpeg() で回収する子プロセス
    """

    # 起動結果が呼び出し元に届く前に切断されても、プロセスの所有権を失わないようにする
    startup = asyncio.create_task(asyncio.create_subprocess_exec(
        LIBRARY_PATH['FFmpeg'], *options,
        stdin=asyncio.subprocess.PIPE if use_stdin else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE if log_stderr else asyncio.subprocess.DEVNULL,
        limit=limit,
    ))
    try:
        return await asyncio.shield(startup)
    except asyncio.CancelledError:
        # 起動失敗も回収し、元のキャンセルを呼び出し元へ伝える
        result = (await asyncio.gather(startup, return_exceptions=True))[0]
        if isinstance(result, asyncio.subprocess.Process):
            await StopFFmpeg(result)
        raise


class LiveMosaicStream:
    """ 放送 TS を独立に受信・デコードし、合成映像を視聴者間で共有する。 """

    FRAME_RATE: ClassVar[str] = '30000/1001'
    FRAME_INTERVAL: ClassVar[float] = 1001 / 30000
    FRAME_TIMEOUT: ClassVar[float] = 2.0
    TS_CHUNK_BYTES: ClassVar[int] = 188 * 128
    OUTPUT_CHUNK_BYTES: ClassVar[int] = 188 * 16
    # 合成直後のキーフレームなど、複数の TS チャンクがまとめて届く場合の一時的な待ち行列
    CLIENT_QUEUE_CHUNKS: ClassVar[int] = 128
    # 内部の HLS 多重化はセグメントの書き出し中に短時間止まりうるため、待たずに済むよう約4秒分 (3MB) を確保する
    # 待ち合わせると tee の FIFO を経由して合成器と全タイルの入力まで止まるため、溢れたら切り離して作り直させる
    HLS_CLIENT_QUEUE_CHUNKS: ClassVar[int] = 1024
    # HLS 用 TS の映像 PID。tee の HLS 出力で mpegts_start_pid を固定し、映像を最初にマップしているため必ずこの値になる
    HLS_VIDEO_PID: ClassVar[int] = 0x100
    # 途中参加した HLS 購読がキーフレームを待つ上限。GOP は1秒なので通常は数十チャンクで見つかる
    HLS_KEYFRAME_WAIT_CHUNKS: ClassVar[int] = 1024
    _instances: ClassVar[dict[tuple[MosaicQuality, tuple[str, ...]], LiveMosaicStream]] = {}

    def __init__(self, quality: MosaicQuality, channels: list[Channel]) -> None:
        """
        1つのライブ合成セッションを初期化する。

        Args:
            quality (MosaicQuality): 合成出力の画質
            channels (list[Channel]): 左上から右下へ配置する表示対象の地デジ局（1〜9局）

        Returns:
            None
        """

        # セッションの共有キーと入力局。subscribe() と run() で参照し、配信中は変更しない
        self._key = (quality, tuple(channel.display_channel_id for channel in channels))
        self._channels = channels
        self._owner_id = f'Mosaic-{uuid4().hex}'

        # 3×3 の枠と黒画面。decodeTile() が NV12 フレームを置き、feedTile() が一定周期で読み取る
        self._width, self._height = (640, 360) if quality == '1080p' else (426, 240)
        self._bitrate = '6000k' if quality == '1080p' else '3000k'
        frame_pixels = self._width * self._height
        self._black_frame = bytes([16]) * frame_pixels + bytes([128]) * (frame_pixels // 2)
        canvas_width = 1920 if quality == '1080p' else 1280
        columns = (0, self._width, canvas_width - self._width)
        self._tiles = [MosaicTile(columns[index % 3], index // 3 * self._height) for index in range(len(channels))]
        # 下段が空の場合もキャンバスの寸法を保つため、右下に黒いダミー枠を置く
        if len(channels) < 7:
            self._tiles.append(MosaicTile(columns[2], 2 * self._height))

        # 映像のみの公開 TS と HLS 用の音声付き TS で出力先を分け、合成タスクは購読全体で共有する
        self._clients: dict[bool, set[MosaicClient]] = {False: set(), True: set()}
        # キーフレームの到着を待っている HLS 購読と、待ち始めてから見送ったチャンク数。
        # subscribe() で登録し、publish() が PAT/PMT とキーフレームの位置から配り始めた時点で取り除く
        self._hls_waiting_clients: dict[MosaicClient, int] = {}
        # 直前に配った HLS 用チャンク。キーフレーム直前の PAT/PMT がチャンク境界をまたいでも先頭から渡せるように保持する
        self._last_hls_chunk = b''
        # HLS 購読があるときだけ、各局の受信タスクが TS を音声デコーダーへ分岐する
        self._audio_requested = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._stopping = False


    @classmethod
    async def subscribe(
        cls, quality: MosaicQuality, channels: list[Channel], *, with_audio: bool = False,
    ) -> AsyncGenerator[bytes, None]:
        """
        同じ局構成と画質の合成セッションに接続する。

        Args:
            quality (MosaicQuality): 合成出力の画質
            channels (list[Channel]): 配置順の入力局
            with_audio (bool): HLS 用の局別音声を含めるか

        Returns:
            AsyncGenerator[bytes, None]: MPEG-TS のチャンク
        """

        key = (quality, tuple(channel.display_channel_id for channel in channels))
        stream = cls._instances.get(key)

        # 直前の視聴者が切断した場合は、チューナーの解放完了を待ってから再度開く
        while stream is not None and stream._stopping:
            assert stream._task is not None
            await asyncio.shield(asyncio.gather(stream._task, return_exceptions=True))
            stream = cls._instances.get(key)

        # セッション作成とクライアント登録の間に await を挟まず、多重起動を避ける
        if stream is None:
            stream = cls(quality, channels)
            cls._instances[key] = stream
            stream._task = asyncio.create_task(stream.run())
            stream._task.add_done_callback(stream.finish)

        client: MosaicClient = asyncio.Queue(maxsize=cls.HLS_CLIENT_QUEUE_CHUNKS if with_audio else cls.CLIENT_QUEUE_CHUNKS)
        stream._clients[with_audio].add(client)
        if with_audio:
            # 稼働中の合成 TS に途中参加すると GOP の途中から届き、パッケージャーが SPS/PPS を得られないことがある
            # そのため HLS 購読には、次のキーフレームの直前にある PAT/PMT から配り始める
            stream._hls_waiting_clients[client] = 0
            stream._audio_requested.set()
        try:
            while (data := await client.get()) is not None:
                yield data
        finally:
            stream._clients[with_audio].discard(client)
            stream._hls_waiting_clients.pop(client, None)
            stream.stopIfUnused()


    def stopIfUnused(self) -> None:
        """
        購読がなくなった出力の処理を止め、全出力が不要なら受信も終了する。

        Args:
            なし

        Returns:
            None
        """

        if not self._clients[True]:
            self._audio_requested.clear()
        if not any(self._clients.values()) and not self._stopping:
            assert self._task is not None
            self._stopping = True
            # 合成タスク自身が最後の購読を切った場合は送信ループを抜け、後始末への await をキャンセルしない
            if self._task is not asyncio.current_task():
                self._task.cancel()


    async def publish(self, data: bytes, with_audio: bool) -> None:
        """
        多重化済みの TS を対応する出力の購読者へ配る。

        Args:
            data (bytes): MPEG-TS チャンク
            with_audio (bool): 音声トラックを含む HLS 用の出力か

        Returns:
            None
        """

        clients = self._clients[with_audio]

        # キーフレームを待っている HLS 購読があれば、このチャンクから配り始められるかを調べる
        start_data: bytes | None = None
        if with_audio:
            if self._hls_waiting_clients:
                buffer = self._last_hls_chunk + data
                start_offset = self.findHLSStartOffset(buffer)
                if start_offset is not None:
                    start_data = buffer[start_offset:]
            self._last_hls_chunk = data

        for client in tuple(clients):
            # 途中参加の HLS 購読は、キーフレームの位置が見つかるまでチャンクを渡さない
            if client in self._hls_waiting_clients:
                if start_data is not None:
                    data_to_send = start_data
                elif self._hls_waiting_clients[client] >= self.HLS_KEYFRAME_WAIT_CHUNKS:
                    # キーフレームを判別できない TS でも配信が始まらないままにならないよう、上限を過ぎたらそのまま流す
                    logging.warning(f'[{self._owner_id}] HLS keyframe was not found. Starting HLS input without alignment.')
                    data_to_send = data
                else:
                    self._hls_waiting_clients[client] += 1
                    continue
                del self._hls_waiting_clients[client]
            else:
                data_to_send = data

            # HTTP の遅い接続や長時間停止した HLS 多重化は待たずに切り離し、合成器と他の視聴者へ影響させない
            # 切り離された HLS は LiveMosaicHLS 側で終了し、次のマスタープレイリスト要求で作り直される
            if client.full():
                output = 'HLS input' if with_audio else 'MPEG-TS'
                logging.warning(f'[{self._owner_id}] Disconnecting a {output} subscriber: output queue is full.')
                client.get_nowait()
                client.put_nowait(None)
                clients.discard(client)
            else:
                client.put_nowait(data_to_send)
        self.stopIfUnused()
        # readexactly() はパイプに大量の出力があると中断せずに連続で返る。
        # HTTP 送信や HLS 多重化がキューを消費する機会を確保してから、次のチャンクを配る。
        if clients:
            await asyncio.sleep(0)


    @classmethod
    def findHLSStartOffset(cls, data: bytes) -> int | None:
        """
        HLS 用 TS の中から、映像キーフレームとその直前の PAT の位置を探す。

        Args:
            data (bytes): 188 バイト境界から始まる MPEG-TS

        Returns:
            int | None: 配り始めるバイト位置。キーフレームがなければ None
        """

        packet_size = 188
        for keyframe_offset in range(0, len(data) - packet_size + 1, packet_size):
            packet = data[keyframe_offset:keyframe_offset + packet_size]
            # 同期バイトがずれている場合は、位置を合わせられないため探索しない
            if packet[0] != 0x47:
                return None
            pid = ((packet[1] & 0x1F) << 8) | packet[2]
            payload_unit_start = packet[1] & 0x40
            has_adaptation_field = packet[3] & 0x20
            # FFmpeg の mpegts マルチプレクサーは、キーフレームの PES 先頭に random_access_indicator を立てる
            if not (
                pid == cls.HLS_VIDEO_PID and payload_unit_start and has_adaptation_field and
                packet[4] > 0 and packet[5] & 0x40
            ):
                continue

            # キーフレームの前には PAT/PMT が強制的に出力されるため、直前の PAT から渡してプログラム構成をすぐ伝える
            for pat_offset in range(keyframe_offset, -1, -packet_size):
                if data[pat_offset + 1] & 0x1F == 0 and data[pat_offset + 2] == 0:
                    return pat_offset
            return keyframe_offset
        return None


    @classmethod
    async def closeAll(cls) -> None:
        """
        サーバーの終了時に、合成プロセスと全入力を回収する。

        Args:
            なし

        Returns:
            None
        """

        tasks: list[asyncio.Task[None]] = []
        for stream in cls._instances.values():
            assert stream._task is not None
            if not stream._stopping:
                stream._stopping = True
                stream._task.cancel()
            tasks.append(stream._task)
        await asyncio.gather(*tasks, return_exceptions=True)


    async def run(self) -> None:
        """
        合成器を実行し、QSV の起動に失敗した場合はソフトウェアで再試行する。

        Args:
            なし

        Returns:
            None
        """

        try:
            qsv_device = self.getQSVDevice()
            if qsv_device is not None:
                if await self.runCompositor(qsv_device) or self._stopping:
                    return
                logging.warning(f'[{self._owner_id}] QSV mosaic startup failed. Falling back to software.')
            await self.runCompositor(None)
        except (OSError, RuntimeError) as error:
            logging.error(f'[{self._owner_id}] Mosaic stream failed: {error}')


    def finish(self, task: asyncio.Task[None]) -> None:
        """
        実行前にキャンセルされた場合も含め、配信タスクの終了を購読者へ通知する。

        Args:
            task (asyncio.Task[None]): 終了した合成タスク

        Returns:
            None
        """

        if not task.cancelled() and (error := task.exception()) is not None:
            logging.error(f'[{self._owner_id}] Mosaic stream failed:', exc_info=error)
        # キューが一杯でも終了を通知し、他のクライアントや配信終了を妨げない
        for clients in self._clients.values():
            for client in clients:
                if client.full():
                    client.get_nowait()
                client.put_nowait(None)
        self._instances.pop(self._key, None)


    @staticmethod
    def getQSVDevice() -> str | None:
        """
        FFmpeg が利用する QSV デバイス候補を選ぶ。

        Args:
            なし

        Returns:
            str | None: FFmpeg に渡すデバイス記述。候補がなければ None
        """

        # Windows では D3D11、Linux では公開された DRM レンダーノードを使う
        if sys.platform == 'win32':
            return 'qsv=qs:hw,child_device_type=d3d11va'
        for node in sorted(Path('/dev/dri').glob('renderD*')):
            # Intel 以外のノードを優先しない。コンテナに sysfs がなければ実際の起動で判定する
            vendor = Path('/sys/class/drm') / node.name / 'device/vendor'
            try:
                if vendor.read_text().strip() != '0x8086':
                    continue
            except OSError:
                pass
            return f'qsv=qs:hw,child_device={node}'
        return None


    async def runCompositor(self, qsv_device: str | None) -> bool:
        """
        各枠から固定フレームレートで受け取り、合成した MPEG-TS を配信する。

        Args:
            qsv_device (str | None): QSV デバイス記述。None ならソフトウェア合成

        Returns:
            bool: 合成 MPEG-TS の出力が一度でも開始したか
        """

        servers: list[asyncio.Server] = []
        feeders: list[asyncio.Task[None]] = []
        decoders: list[asyncio.Task[None]] = []
        audio_tracks = [LiveMosaicAudio() for _ in self._channels]
        process: asyncio.subprocess.Process | None = None
        started = False
        try:
            options = ['-nostdin', '-hide_banner', '-loglevel', 'error']
            if qsv_device is not None:
                options += ['-init_hw_device', qsv_device, '-filter_hw_device', 'qs']

            filters: list[str] = []
            layout: list[str] = []
            connected_tiles: set[int] = set()
            for index, tile in enumerate(self._tiles):
                # 名前付きパイプの実装差を避け、FFmpeg の入力ごとにループバック TCP を開く
                def ConnectTile(
                    _reader: asyncio.StreamReader, writer: asyncio.StreamWriter,
                    index: int = index, tile: MosaicTile = tile,
                ) -> None:
                    # 合成器は枠ごとに1本の接続を開くため、余分な接続へのフレーム送信を防ぐ
                    if index in connected_tiles:
                        writer.transport.abort()
                        return
                    connected_tiles.add(index)
                    audio = audio_tracks[index] if index < len(audio_tracks) else None
                    feeders.append(asyncio.create_task(self.feedTile(tile, index, writer, audio)))

                server = await asyncio.start_server(ConnectTile, '127.0.0.1', 0)
                servers.append(server)
                port = int(server.sockets[0].getsockname()[1])
                options += [
                    '-thread_queue_size', '4', '-analyzeduration', '1', '-probesize', '32',
                    '-f', 'rawvideo', '-pixel_format', 'nv12', '-video_size', f'{self._width}x{self._height}',
                    '-framerate', self.FRAME_RATE, '-i', f'tcp://127.0.0.1:{port}',
                ]
                # xstack_qsv には同じデバイスにアップロードした NV12 を渡す
                if qsv_device is not None:
                    # 複数入力の同期と QSV の非同期処理で参照中のサーフェスが重なるため、固定プールに余裕を持たせる
                    filters.append(f'[{index}:v]hwupload=extra_hw_frames=64[v{index}]')
                    layout.append(f'{tile.x}_{tile.y}_{self._width}x{self._height}')
                else:
                    filters.append(f'[{index}:v]format=yuv420p[v{index}]')
                    layout.append(f'{tile.x}_{tile.y}')

            # 局別の PCM を同じ合成器に入れる。HLS 購読がない間は無音を供給する
            for index, audio in enumerate(audio_tracks):
                def ConnectAudio(
                    _reader: asyncio.StreamReader, writer: asyncio.StreamWriter,
                    index: int = index, audio: LiveMosaicAudio = audio,
                ) -> None:
                    connection_id = len(self._tiles) + index
                    if connection_id in connected_tiles:
                        writer.transport.abort()
                        return
                    connected_tiles.add(connection_id)
                    feeders.append(asyncio.create_task(audio.feed(writer)))

                server = await asyncio.start_server(ConnectAudio, '127.0.0.1', 0)
                servers.append(server)
                port = int(server.sockets[0].getsockname()[1])
                options += [
                    '-thread_queue_size', '16', '-analyzeduration', '1', '-probesize', '32',
                    '-f', 's16le', '-ar', str(LiveMosaicAudio.SAMPLE_RATE), '-ac', str(LiveMosaicAudio.CHANNELS),
                    '-i', f'tcp://127.0.0.1:{port}',
                ]

            labels = ''.join(f'[v{index}]' for index in range(len(self._tiles)))
            stack_filter = 'xstack_qsv' if qsv_device is not None else 'xstack'
            filters.append(f'{labels}{stack_filter}=inputs={len(self._tiles)}:layout={"|".join(layout)}:fill=black[out]')
            options += ['-filter_complex', ';'.join(filters), '-map', '[out]', '-g', '30', '-bf', '0']
            for index in range(len(audio_tracks)):
                options += ['-map', f'{len(self._tiles) + index}:a:0']
            options += ['-c:a', 'aac', '-b:a', '96k', '-max_interleave_delta', '250000']
            if qsv_device is not None:
                # FFmpeg 7.1 は出力の -color_range / -colorspace をフィルターの形式制約にも使う
                # QSV フレームにソフトウェアの auto_scale が挿入されないよう、色情報はエンコード後に SPS へ設定する
                options += [
                    '-c:v', 'h264_qsv', '-look_ahead', '0',
                    '-bsf:v', 'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
                ]
            else:
                options += [
                    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
                    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
                ]
            options += ['-b:v', self._bitrate, '-maxrate', self._bitrate, '-bufsize', self._bitrate]

            async def ReadAudioOutput(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
                # HLS 購読がなくても tee の出力を読み続け、映像のみの配信をブロックしない
                try:
                    while True:
                        data = await reader.readexactly(self.OUTPUT_CHUNK_BYTES)
                        await self.publish(data, with_audio=True)
                except (asyncio.IncompleteReadError, OSError):
                    pass
                finally:
                    writer.transport.abort()

            def ConnectAudioOutput(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
                connection_id = len(self._tiles) + len(audio_tracks)
                if connection_id in connected_tiles:
                    writer.transport.abort()
                    return
                connected_tiles.add(connection_id)
                feeders.append(asyncio.create_task(ReadAudioOutput(reader, writer)))

            audio_output = await asyncio.start_server(ConnectAudioOutput, '127.0.0.1', 0)
            servers.append(audio_output)
            audio_port = int(audio_output.sockets[0].getsockname()[1])
            # 映像を一度だけエンコードし、tee で無音の公開 MPEG-TS と HLS 用の TS を作る
            # HLS 出力の書き込みを別スレッドに分離し、内部の読み取り待ちが公開 MPEG-TS を止めないようにする
            options += [
                '-f', 'tee',
                '[select=v:f=mpegts:flush_packets=1]pipe:1|'
                '[f=mpegts:mpegts_start_pid=0x100:flush_packets=1:max_interleave_delta=250000:use_fifo=1:fifo_options=queue_size=3072]'
                f'tcp://127.0.0.1:{audio_port}',
            ]

            process = await StartFFmpeg(options, log_stderr=True)
            assert process.stdout is not None
            assert process.stderr is not None

            async def ReadErrors() -> None:
                # stderr を継続して回収し、GPU 初期化などの失敗原因をログに残す
                assert process is not None and process.stderr is not None
                while line := await process.stderr.readline():
                    logging.warning(f'[{self._owner_id}] FFmpeg: {line.decode(errors="replace").strip()}')

            feeders.append(asyncio.create_task(ReadErrors()))
            # 最初は黒のまま合成器を起動し、デバイスの初期化に失敗した時にチューナーを二重取得しない
            async with asyncio.timeout(12):
                data = await process.stdout.readexactly(self.OUTPUT_CHUNK_BYTES)
            started = True
            use_mirakurun = UsesMirakurunLiveInput()
            for index, channel in enumerate(self._channels):
                decoders.append(asyncio.create_task(
                    self.decodeTile(channel, self._tiles[index], use_mirakurun, qsv_device, audio_tracks[index])
                ))

            logging.info(f'[{self._owner_id}] {len(self._channels)}-channel {self._key[0]} mosaic started ({stack_filter}).')
            while not self._stopping:
                await self.publish(data, with_audio=False)
                if self._stopping:
                    break
                async with asyncio.timeout(12):
                    data = await process.stdout.readexactly(self.OUTPUT_CHUNK_BYTES)
        except (asyncio.IncompleteReadError, TimeoutError, OSError) as error:
            logging.warning(f'[{self._owner_id}] Mosaic output stopped: {error}')
        finally:
            # 新規接続を止め、プロセスと各局のチューナーを回収する
            self._stopping = self._stopping or not any(self._clients.values()) or started
            for server in servers:
                server.close()
            for task in (*feeders, *decoders):
                task.cancel()
            await asyncio.gather(*feeders, return_exceptions=True)
            if process is not None:
                await StopFFmpeg(process)
            await asyncio.gather(*decoders, return_exceptions=True)
            await asyncio.gather(*(server.wait_closed() for server in servers))
            if started:
                logging.info(f'[{self._owner_id}] Mosaic stream stopped.')
        return started


    async def feedTile(
        self, tile: MosaicTile, index: int, writer: asyncio.StreamWriter, audio: LiveMosaicAudio | None = None,
    ) -> None:
        """
        受信済みフレームまたは黒画面を、他の入力と独立した周期で合成器へ渡す。

        Args:
            tile (MosaicTile): 読み出す枠
            index (int): 枠のインデックス
            writer (asyncio.StreamWriter): FFmpeg 入力へのループバック TCP 接続
            audio (LiveMosaicAudio | None): この枠と同じ周期で送る音声

        Returns:
            None
        """

        loop = asyncio.get_running_loop()
        next_frame_at = loop.time()
        report_at = next_frame_at + 15
        frame_index = 0
        try:
            while True:
                # デコーダーがチューナー取得や復旧を待っている間も、合成器には毎フレーム入力を供給する
                now = loop.time()
                frame = tile.nextFrame(now, self.FRAME_TIMEOUT)
                if audio is not None:
                    audio.advanceFrame(frame_index, frame is not None)
                    frame_index += 1
                writer.write(frame if frame is not None else self._black_frame)
                await writer.drain()
                # 継続する引っ掛かりを判別できるよう、先読み枯渇と溢れを局単位で記録する
                if now >= report_at:
                    if tile.repeated_frames >= 10 or tile.dropped_frames >= 10:
                        channel = self._channels[index]
                        logging.warning(
                            f'[{self._owner_id}-{channel.display_channel_id}] Mosaic tile in last 15 s: '
                            f'{tile.repeated_frames} repeated, {tile.dropped_frames} dropped frames.'
                        )
                    tile.repeated_frames = 0
                    tile.dropped_frames = 0
                    report_at = now + 15
                next_frame_at = max(next_frame_at + self.FRAME_INTERVAL, loop.time())
                await asyncio.sleep(max(0, next_frame_at - loop.time()))
        except OSError:
            pass
        finally:
            # 大きな未送信フレームを残さず、合成器の終了時にもすぐに切断する
            writer.transport.abort()


    async def decodeTile(
        self, channel: Channel, tile: MosaicTile, use_mirakurun: bool, qsv_device: str | None,
        audio: LiveMosaicAudio | None = None,
    ) -> None:
        """
        1局のデコードを維持し、入力断があれば他の枠を止めずに復旧する。

        Args:
            channel (Channel): 受信する局
            tile (MosaicTile): デコード結果の書き込み先
            use_mirakurun (bool): Mirakurun / mirakc から受信するか
            qsv_device (str | None): 利用する QSV デバイス。None ならソフトウェアデコード
            audio (LiveMosaicAudio | None): 同じ放送 TS から分岐する局別音声

        Returns:
            None
        """

        channel_owner_id = f'{self._owner_id}-{channel.display_channel_id}'
        task = asyncio.current_task()
        assert task is not None
        while True:
            process: asyncio.subprocess.Process | None = None
            writer_task: asyncio.Task[None] | None = None
            decoded_frame = False
            retry_without_qsv = False
            try:
                # 受信できた局だけデコーダーを起動する。EDCB の TS は対象サービスを指定して映像を取り出す
                async with OpenMosaicTSInput(channel, channel_owner_id, use_mirakurun) as reader:
                    options = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-filter_threads', '2']
                    video_filter = f'bwdif=mode=send_frame:deint=interlaced,scale={self._width}:{self._height},fps={self.FRAME_RATE},format=nv12'
                    if qsv_device is not None:
                        options += [
                            '-init_hw_device', qsv_device, '-filter_hw_device', 'qs',
                            '-hwaccel', 'qsv', '-hwaccel_device', 'qs', '-hwaccel_output_format', 'qsv',
                        ]
                        video_filter = (
                            f'vpp_qsv=deinterlace=advanced:w={self._width}:h={self._height}:framerate={self.FRAME_RATE},'
                            'hwdownload,format=nv12'
                        )
                    video_stream = '0:v:0' if use_mirakurun else f'0:p:{channel.service_id}:v:0'
                    options += [
                        '-threads', '2', '-f', 'mpegts', '-analyzeduration', '1000000', '-i', 'pipe:0',
                        '-map', video_stream, '-an', '-vf', video_filter, '-c:v', 'rawvideo', '-threads:v', '1',
                        # フィルターでレート調整済み。rawvideo 出力で PTS の間隔を埋めるための複製を行わない
                        '-fps_mode', 'passthrough',
                        '-pix_fmt', 'nv12', '-flush_packets', '1', '-f', 'rawvideo', 'pipe:1',
                    ]
                    process = await StartFFmpeg(
                        options, use_stdin=True,
                        # NV12 の1フレームを読み切る前に stdout の読み取り停止・再開を繰り返さないようにする
                        limit=len(self._black_frame),
                    )
                    assert process.stdin is not None
                    assert process.stdout is not None
                    stdin = process.stdin
                    audio_task = (
                        asyncio.create_task(self.decodeAudio(audio, '0:a:0' if use_mirakurun else f'0:p:{channel.service_id}:a:0'))
                        if audio is not None else None
                    )

                    async def WriteTS() -> None:
                        # TS の読み取りとデコード済みフレームの読み取りを並行して進める
                        try:
                            while True:
                                async with asyncio.timeout(15):
                                    chunk = await reader.readexactly(self.TS_CHUNK_BYTES)
                                if audio is not None and self._audio_requested.is_set():
                                    audio.writeTS(chunk)
                                stdin.write(chunk)
                                await stdin.drain()
                        except (aiohttp.ClientError, asyncio.IncompleteReadError, OSError):
                            pass
                        finally:
                            stdin.close()

                    writer_task = asyncio.create_task(WriteTS())
                    try:
                        while True:
                            timeout = 5 if decoded_frame else 15
                            async with asyncio.timeout(timeout):
                                frame = await process.stdout.readexactly(len(self._black_frame))
                            tile.pushFrame(frame, asyncio.get_running_loop().time())
                            decoded_frame = True
                    finally:
                        # チューナーや HTTP 接続の終了待ちより先に、ローカルの FFmpeg を回収する
                        writer_task.cancel()
                        if audio_task is not None:
                            audio_task.cancel()
                        try:
                            await asyncio.gather(writer_task, return_exceptions=True)
                            await StopFFmpeg(process)
                        finally:
                            if audio_task is not None:
                                await asyncio.gather(audio_task, return_exceptions=True)
            except (aiohttp.ClientError, asyncio.IncompleteReadError, OSError) as error:
                # チューナー解放中の例外で CancelledError が上書きされても、切断後に局を再起動しない
                if task.cancelling():
                    logging.warning(f'[{channel_owner_id}] Tile cleanup failed: {type(error).__name__}: {error}')
                    raise asyncio.CancelledError from error

                # デコーダー起動後に入力を処理できなかった場合、この局だけソフトウェア経路を試す
                retry_without_qsv = qsv_device is not None and process is not None and not decoded_frame
                if retry_without_qsv:
                    logging.warning(f'[{channel_owner_id}] QSV tile decoder failed. Falling back to software: {type(error).__name__}.')
                logging.debug(f'[{channel_owner_id}] Tile input stopped: {error}')
            finally:
                tile.resetFrames()

            if retry_without_qsv:
                qsv_device = None
            else:
                # 放送休止やチューナー不足の局は黒表示のまま間隔を空けて再接続する
                await asyncio.sleep(10)


    async def decodeAudio(self, audio: LiveMosaicAudio, stream: str) -> None:
        """
        受信済み TS の主音声を独立に PCM 化する。

        Args:
            audio (LiveMosaicAudio): 放送 TS と PCM の受け渡し
            stream (str): FFmpeg が選択する主音声のストリーム指定

        Returns:
            None
        """

        # 音声が含まれない局・受信エラーの局でも映像デコーダーは継続する
        while True:
            # MPEG-TS だけが視聴されている間は、局別の音声デコーダーを起動しない
            await self._audio_requested.wait()
            queue = audio.openInput()
            process: asyncio.subprocess.Process | None = None
            try:
                process = await StartFFmpeg([
                    '-nostdin', '-hide_banner', '-loglevel', 'error',
                    '-f', 'mpegts', '-analyzeduration', '1000000', '-i', 'pipe:0', '-map', stream,
                    '-vn', '-af', 'aresample=48000:async=1', '-ac', str(LiveMosaicAudio.CHANNELS),
                    '-c:a', 'pcm_s16le', '-flush_packets', '1', '-f', 's16le', 'pipe:1',
                ], use_stdin=True)
                assert process.stdin is not None and process.stdout is not None
                stdin = process.stdin
                stdout = process.stdout

                async def WriteAudioTS() -> None:
                    try:
                        while True:
                            stdin.write(await queue.get())
                            await stdin.drain()
                    except OSError:
                        pass
                    finally:
                        stdin.close()

                writer = asyncio.create_task(WriteAudioTS())
                try:
                    while True:
                        async with asyncio.timeout(10):
                            pcm = await stdout.readexactly(LiveMosaicAudio.PCM_READ_BYTES)
                        audio.writePCM(pcm)
                finally:
                    writer.cancel()
                    await asyncio.gather(writer, return_exceptions=True)
            except (OSError, asyncio.IncompleteReadError):
                pass
            finally:
                audio.closeInput()
                if process is not None:
                    await StopFFmpeg(process)
            await asyncio.sleep(5)
