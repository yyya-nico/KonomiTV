from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import ClassVar


class LiveMosaicAudio:
    """ 1局の PCM をバッファし、映像のフレーム周期に対応する音声を合成器へ送る。 """

    SAMPLE_RATE: ClassVar[int] = 48000
    CHANNELS: ClassVar[int] = 2
    SAMPLE_BYTES: ClassVar[int] = CHANNELS * 2
    PCM_READ_BYTES: ClassVar[int] = 960 * SAMPLE_BYTES
    # 復旧直後の古い音声や受信のバーストで遅延がたまり過ぎないようにする
    MAX_PCM_BYTES: ClassVar[int] = SAMPLE_RATE * SAMPLE_BYTES // 2
    # 映像の8フレームの先読みと、デコード順の並べ替えにかかる時間を見込んで PCM を保持する
    START_PCM_BYTES: ClassVar[int] = SAMPLE_RATE * SAMPLE_BYTES * 3 // 8

    def __init__(self) -> None:
        """
        放送 TS の分岐キューと合成器との受け渡しを初期化する。

        Args:
            なし

        Returns:
            None
        """

        # 放送 TS の書き込み側から参照するキュー。局別の音声デコーダーが動いている間だけ設定する
        self._input: asyncio.Queue[bytes] | None = None

        # 音声デコーダーからの PCM と、映像のフレームごとに切り出した合成器向け PCM を保持する
        self._pcm = bytearray()
        self._output: asyncio.Queue[tuple[int, bytes]] = asyncio.Queue(maxsize=64)
        self._primed = False


    def openInput(self) -> asyncio.Queue[bytes]:
        """
        新しい音声デコーダーへ分岐する TS のキューを作る。

        Args:
            なし

        Returns:
            asyncio.Queue[bytes]: 局別 FFmpeg に書き込む TS チャンクのキュー
        """

        self._input = asyncio.Queue(maxsize=32)
        return self._input


    def closeInput(self) -> None:
        """
        音声デコーダーの終了時に受信 PCM を破棄する。

        Args:
            なし

        Returns:
            None
        """

        self._input = None
        self._pcm.clear()
        self._primed = False


    def writeTS(self, chunk: bytes) -> None:
        """
        受信中の TS を音声 FFmpeg へ分岐する。

        Args:
            chunk (bytes): 元の放送 TS

        Returns:
            None
        """

        queue = self._input
        if queue is not None:
            # 音声デコードが遅れても映像経路を止めず、TS パケット境界ごと古い入力を捨てる
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(chunk)


    def writePCM(self, chunk: bytes) -> None:
        """
        デコードされた PCM を受け取り、一定量を超えた古い音声を捨てる。

        Args:
            chunk (bytes): 48 kHz・ステレオ・16 bit PCM

        Returns:
            None
        """

        self._pcm.extend(chunk)
        if len(self._pcm) > self.MAX_PCM_BYTES:
            del self._pcm[:-self.MAX_PCM_BYTES]


    def advanceFrame(self, frame_index: int, has_picture: bool) -> None:
        """
        合成器の映像1フレームと同じ長さの PCM を出力キューに入れる。

        Args:
            frame_index (int): 合成器へ送った映像フレームのインデックス
            has_picture (bool): 局の映像があるか

        Returns:
            None
        """

        # 30000/1001 fps の境界からサンプル数を決め、1601/1602 サンプルを交互に使って累積誤差を防ぐ
        sample_start = frame_index * self.SAMPLE_RATE * 1001 // 30000
        sample_end = (frame_index + 1) * self.SAMPLE_RATE * 1001 // 30000
        position = sample_start * self.SAMPLE_BYTES
        size = (sample_end - sample_start) * self.SAMPLE_BYTES
        chunk = bytes(size)
        if has_picture:
            # 音声も先読みして、TS のバーストで短い無音が頻発するのを抑える
            if len(self._pcm) >= (size if self._primed else self.START_PCM_BYTES):
                self._primed = True
                chunk = bytes(self._pcm[:size])
                del self._pcm[:size]
            else:
                self._primed = False
        else:
            # 黒枠でも音声トラックと時刻を維持し、復旧時に古い映像・音声を組み合わせない
            self._primed = False
            if len(self._pcm) > self.START_PCM_BYTES:
                del self._pcm[:-self.START_PCM_BYTES]
        if self._output.full():
            self._output.get_nowait()
        self._output.put_nowait((position, chunk))


    async def feed(self, writer: asyncio.StreamWriter) -> None:
        """
        映像のフレーム数に同期させた PCM を FFmpeg へ書き込む。

        Args:
            writer (asyncio.StreamWriter): 合成器へのループバック接続

        Returns:
            None
        """

        try:
            sent_bytes = 0
            silence = bytes(self.PCM_READ_BYTES)
            while True:
                position, chunk = await self._output.get()
                # 合成器が音声入力を開くまでに溢れた分も、尺を短くせず無音で埋めて映像の時刻と揃える
                while sent_bytes < position:
                    missing = min(position - sent_bytes, len(silence))
                    writer.write(silence[:missing])
                    await writer.drain()
                    sent_bytes += missing
                writer.write(chunk)
                await writer.drain()
                sent_bytes += len(chunk)
        except OSError:
            pass
        finally:
            with suppress(OSError):
                writer.transport.abort()
