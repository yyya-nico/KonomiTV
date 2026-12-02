from collections.abc import AsyncGenerator
from typing import Annotated

from anyio import CancelScope, create_task_group
from fastapi import APIRouter, HTTPException, Path, status
from fastapi.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.models.Channel import Channel
from app.streams.LiveMosaicStream import LiveMosaicStream, MosaicQuality


router = APIRouter(
    tags = ['Streams'],
    prefix = '/api/streams/mosaic',
)


class MosaicStreamingResponse(StreamingResponse):
    """ HTTP の切断時に合成配信の購読を確実に終了する。 """

    def __init__(self, stream: AsyncGenerator[bytes, None]) -> None:
        """
        合成ストリームを HTTP 応答にする。

        Args:
            stream (AsyncGenerator[bytes, None]): レスポンスの終了まで購読するストリーム

        Returns:
            None
        """

        # stream_response() の送信失敗時にも明示的に閉じられるよう、購読のジェネレーターを保持する
        self._stream = stream
        super().__init__(stream, media_type='video/mp2t', headers={'Cache-Control': 'no-store'})


    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """
        MPEG-TS の送信と並行してクライアントの切断を監視する。

        Args:
            scope (Scope): ASGI リクエストのスコープ
            receive (Receive): ASGI の受信関数
            send (Send): ASGI の送信関数

        Returns:
            None
        """

        # ASGI のバージョンや send() が切断時に例外を返すかにかかわらず、受信側でも切断を検知する
        async with create_task_group() as group:
            async def SendStream() -> None:
                try:
                    await self.stream_response(send)
                except OSError:
                    # 送信側で切断が先に判明した場合も、受信待ちを解除する
                    pass
                finally:
                    group.cancel_scope.cancel()

            group.start_soon(SendStream)
            await self.listen_for_disconnect(receive)
            group.cancel_scope.cancel()


    async def stream_response(self, send: Send) -> None:
        """
        HTTP 応答を送信し、完了または中断時に購読を解除する。

        Args:
            send (Send): ASGI の送信関数

        Returns:
            None
        """

        try:
            await super().stream_response(send)
        finally:
            # send() で接続が閉じ、async for の途中で抜けた場合にもチューナー解放につなげる
            with CancelScope(shield=True):
                await self._stream.aclose()


@router.get(
    '/{quality}/mpegts',
    summary = 'ライブ合成 MPEG-TS ストリーム API',
    response_class = Response,
    responses = {
        status.HTTP_200_OK: {
            'description': '地デジの主サービスを3×3に合成した H.264 映像のみのライブ MPEG-TS。',
            'content': {'video/mp2t': {}},
        },
    },
)
async def LiveMosaicMPEGTSStreamAPI(
    quality: Annotated[MosaicQuality, Path(description='合成映像の出力画質。')],
) -> StreamingResponse:
    """
    サーバーで登録されている地デジの主サービスを最大9局合成して配信する。

    Args:
        quality (MosaicQuality): 合成映像の出力画質

    Returns:
        StreamingResponse: 配信中の MPEG-TS ストリーム
    """

    # 放送休止中の主サービスも枠に残し、リモコン番号順で位置が変わらないようにする
    channels = await (
        Channel.filter(type='GR', is_watchable=True, is_subchannel=False, is_radiochannel=False)
        .order_by('remocon_id', 'channel_number', 'display_channel_id')
        .limit(9)
    )
    if not channels:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='No terrestrial TV channels are available')

    return MosaicStreamingResponse(LiveMosaicStream.subscribe(quality, channels))
