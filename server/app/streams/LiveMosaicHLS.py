from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import ClassVar
from uuid import uuid4

from app import logging
from app.models.Channel import Channel
from app.streams.LiveMosaicStream import (
    LiveMosaicStream,
    MosaicQuality,
    StartFFmpeg,
    StopFFmpeg,
)


class LiveMosaicHLS:
    """ 合成済みの H.264 と局別 AAC を、共有のライブ HLS として配信する。 """

    IDLE_SECONDS: ClassVar[int] = 25
    # 最初のセグメントが揃うまでの猶予。masterPlaylist() の待ち時間と揃える
    STARTUP_SECONDS: ClassVar[int] = 20
    # 映像プレイリストの更新がこの秒数止まったら、セグメント長 (2秒) の4倍を超えた停止とみなして作り直す
    STALL_SECONDS: ClassVar[int] = 8
    # Safari などはライブ再生の開始位置を末尾から3セグメント前に取るため、それ以上揃ってからマスターを返す
    READY_SEGMENTS: ClassVar[int] = 3
    _sessions: ClassVar[dict[str, LiveMosaicHLS]] = {}
    _active: ClassVar[dict[tuple[MosaicQuality, tuple[str, ...]], LiveMosaicHLS]] = {}

    def __init__(self, quality: MosaicQuality, channels: list[Channel]) -> None:
        """
        HLS の共有セッションを作成する。

        Args:
            quality (MosaicQuality): 合成画質
            channels (list[Channel]): 合成映像と同順の局一覧

        Returns:
            None
        """

        # URL に含める世代 ID と、配信を共有する画質・局構成。生成中のセッションだけレジストリに載せる
        self.session_id = uuid4().hex
        self.quality: MosaicQuality = quality
        self._channels = channels
        self._key = (quality, tuple(channel.display_channel_id for channel in channels))

        # 配信中だけ有効な一時ディレクトリと、最終 HTTP アクセス時刻。run() とリクエスト処理から参照する
        self._directory: Path | None = None
        self._last_requested_at = asyncio.get_running_loop().time()
        # セグメントの生成が止まったと run() が判定したら True にする。
        # getOrStart() と readMedia() が参照し、終了処理中のセッションへ新しい視聴者をつながないようにする
        self._stalled = False
        self._task = asyncio.create_task(self.run())
        self._task.add_done_callback(self.finish)


    @classmethod
    def getOrStart(cls, quality: MosaicQuality, channels: list[Channel]) -> LiveMosaicHLS:
        """
        同一画質・局構成のセッションを取得する。

        Args:
            quality (MosaicQuality): HLS 映像の画質
            channels (list[Channel]): 局の配置順

        Returns:
            LiveMosaicHLS: 視聴者間で共有されるセッション
        """

        key = (quality, tuple(channel.display_channel_id for channel in channels))
        session = cls._active.get(key)
        # 生成が止まって終了処理中のセッションは再利用せず、新しい session_id で作り直す
        if session is None or session._task.done() or session._stalled:
            session = cls(quality, channels)
            cls._active[key] = session
            cls._sessions[session.session_id] = session
        session._last_requested_at = asyncio.get_running_loop().time()
        return session


    @classmethod
    async def readMedia(cls, quality: MosaicQuality, session_id: str, filename: str) -> bytes | None:
        """
        セッション内のメディアファイルを読み出し、視聴中であることを記録する。

        Args:
            quality (MosaicQuality): URL に含まれる画質
            session_id (str): マスタープレイリストが参照するセッション ID
            filename (str): API で形式を検証済みのファイル名

        Returns:
            bytes | None: メディアファイル。期限切れ・削除済みなら None
        """

        session = cls._sessions.get(session_id)
        # 停止判定済みのセッションも 404 とし、プレイヤーにマスタープレイリストを取り直させる
        if (session is None or session.quality != quality or session._task.done() or session._stalled or
            session._directory is None):
            return None
        # FFmpeg は一時名からリネームして公開するが、古いセグメントは読み出し前に消えることがある
        try:
            content = await asyncio.to_thread((session._directory / filename).read_bytes)
        except FileNotFoundError:
            return None
        session._last_requested_at = asyncio.get_running_loop().time()
        return content


    async def masterPlaylist(self) -> str | None:
        """
        映像と全局の音声プレイリストにセグメントが揃ってからマスターを返す。

        Args:
            なし

        Returns:
            str | None: HLS マスタープレイリスト。起動失敗・タイムアウトなら None
        """

        loop = asyncio.get_running_loop()
        deadline = loop.time() + 20
        renditions = ['video', *(f'audio{index}' for index in range(len(self._channels)))]
        while loop.time() < deadline and not self._task.done():
            directory = self._directory
            if directory is not None:
                playlists = [directory / f'index_{name}.m3u8' for name in renditions]
                # 1本目のセグメントだけで返すとプレイヤーが再生開始位置を確保できず、開始直後に止まりやすい
                if await asyncio.to_thread(self.hasReadySegments, playlists):
                    break
            await asyncio.sleep(0.1)
        else:
            return None

        lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS']
        for index, channel in enumerate(self._channels):
            # HLS 属性値に生の改行や引用符を入れず、日本語局名を選択画面に表示する
            name = channel.name.replace('"', '”').replace('\r', ' ').replace('\n', ' ')
            default = 'YES' if index == 0 else 'NO'
            lines.append(
                f'#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stations",NAME="{name} ({channel.channel_number})",'
                f'DEFAULT={default},AUTOSELECT={default},CHANNELS="2",URI="{self.session_id}/index_audio{index}.m3u8"'
            )
        resolution, bandwidth = ('1920x1080', 7_500_000) if self.quality == '1080p' else ('1280x720', 4_000_000)
        lines += [
            f'#EXT-X-STREAM-INF:BANDWIDTH={bandwidth},RESOLUTION={resolution},FRAME-RATE=29.970,AUDIO="stations"',
            f'{self.session_id}/index_video.m3u8',
        ]
        self._last_requested_at = loop.time()
        return '\n'.join(lines) + '\n'


    def hasReadySegments(self, playlists: list[Path]) -> bool:
        """
        すべてのメディアプレイリストに、再生開始に必要な数のセグメントがあるかを判定する。

        Args:
            playlists (list[Path]): 映像と全局の音声のメディアプレイリスト

        Returns:
            bool: すべてのプレイリストに READY_SEGMENTS 本以上のセグメントがあれば True
        """

        for path in playlists:
            # FFmpeg は一時名からのリネームで置き換えるため、読み取り中に書きかけの内容を見ることはない
            try:
                playlist = path.read_text()
            except FileNotFoundError:
                return False
            if playlist.count('#EXTINF:') < self.READY_SEGMENTS:
                return False
        return True


    async def run(self) -> None:
        """
        合成 TS を再エンコードせず、映像と局別音声の fMP4 セグメントへ分離する。

        Args:
            なし

        Returns:
            None
        """

        # 視聴セッションごとに出力先を分け、終了時にはディレクトリごと回収する
        with TemporaryDirectory(prefix='konomitv-mosaic-hls-') as directory:
            self._directory = Path(directory)
            streams = ['v:0,agroup:stations,name:video']
            streams.extend(
                f'a:{index},agroup:stations,name:audio{index}' for index in range(len(self._channels))
            )
            args = [
                '-nostdin', '-hide_banner', '-loglevel', 'error',
                # セグメントのファイル書き出し中も input thread が TS を読み進められるようにする
                '-thread_queue_size', '512', '-f', 'mpegts', '-analyzeduration', '1000000', '-i', 'pipe:0',
                '-map', '0:v:0', '-map', '0:a', '-c', 'copy', '-bsf:a', 'aac_adtstoasc',
                # 局別音声の1トラックが遅れたときも、他のトラックを長時間待たせない
                '-max_interleave_delta', '500000',
                '-var_stream_map', ' '.join(streams),
                '-hls_time', '2', '-hls_list_size', '6', '-hls_delete_threshold', '3',
                '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init_%v.mp4',
                '-hls_flags', 'delete_segments+temp_file+independent_segments',
                '-hls_segment_filename', str(self._directory / 'segment_%v_%09d.m4s'),
                '-f', 'hls', str(self._directory / 'index_%v.m3u8'),
            ]
            process = await StartFFmpeg(args, use_stdin=True, log_stderr=True)
            assert process.stdin is not None and process.stderr is not None
            stdin, stderr = process.stdin, process.stderr

            async def WriteTS(stream: AsyncGenerator[bytes, None]) -> None:
                # HLS が終了したら合成ストリームも購読解除する
                async with aclosing(stream):
                    loop = asyncio.get_running_loop()
                    try:
                        async for chunk in stream:
                            stdin.write(chunk)
                            started_at = loop.time()
                            async with asyncio.timeout(6):
                                await stdin.drain()
                            elapsed = loop.time() - started_at
                            if elapsed >= 0.5:
                                logging.warning(f'[Mosaic-HLS-{self.session_id}] Packager input stalled for {elapsed:.2f} seconds.')
                    except TimeoutError:
                        logging.warning(f'[Mosaic-HLS-{self.session_id}] Packager did not read input for 6 seconds. Stopping HLS.')
                    except OSError:
                        pass
                    finally:
                        stdin.close()

            async def ReadErrors() -> None:
                while line := await stderr.readline():
                    logging.warning(f'[Mosaic-HLS-{self.session_id}] FFmpeg: {line.decode(errors="replace").strip()}')

            writer = asyncio.create_task(WriteTS(LiveMosaicStream.subscribe(self.quality, self._channels, with_audio=True)))
            errors = asyncio.create_task(ReadErrors())
            try:
                loop = asyncio.get_running_loop()
                started_at = time.time()
                while not writer.done() and loop.time() - self._last_requested_at < self.IDLE_SECONDS:
                    await asyncio.wait((writer,), timeout=1)
                    # プレイヤーがプレイリストを取り続ける限りアイドル終了しないため、生成の停止は別に検知する
                    if await asyncio.to_thread(self.isStalled, started_at):
                        logging.warning(
                            f'[Mosaic-HLS-{self.session_id}] No new segment for {self.STALL_SECONDS} seconds. Restarting HLS.'
                        )
                        self._stalled = True
                        break
                if writer.done():
                    await writer
            finally:
                writer.cancel()
                errors.cancel()
                try:
                    await asyncio.gather(writer, errors, return_exceptions=True)
                finally:
                    await StopFFmpeg(process)
                    self._directory = None


    def isStalled(self, started_at: float) -> bool:
        """
        映像プレイリストの更新が止まっているかを判定する。

        Args:
            started_at (float): パッケージャーを起動した UNIX 時刻

        Returns:
            bool: 起動猶予を過ぎても最初のセグメントがない、またはプレイリストの更新が止まっていれば True
        """

        directory = self._directory
        if directory is None:
            return False
        # FFmpeg は temp_file フラグにより、セグメントを書き終えるたびにプレイリストをリネームで置き換える
        # そのため更新時刻が、最後にセグメントが完成した時刻とみなせる
        try:
            updated_at = (directory / 'index_video.m3u8').stat().st_mtime
        except FileNotFoundError:
            return time.time() - started_at > self.STARTUP_SECONDS
        return time.time() - updated_at > self.STALL_SECONDS


    def finish(self, task: asyncio.Task[None]) -> None:
        """
        完了した HLS セッションをレジストリから除外する。

        Args:
            task (asyncio.Task[None]): 終了した生成タスク

        Returns:
            None
        """

        self._sessions.pop(self.session_id, None)
        if self._active.get(self._key) is self:
            self._active.pop(self._key)
        if not task.cancelled() and (error := task.exception()) is not None:
            logging.error(f'[Mosaic-HLS-{self.session_id}] HLS stream failed:', exc_info=error)


    @classmethod
    async def closeAll(cls) -> None:
        """
        サーバーの終了時に HLS 配信を停止する。

        Args:
            なし

        Returns:
            None
        """

        tasks = [session._task for session in cls._sessions.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
