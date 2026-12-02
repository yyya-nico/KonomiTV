from collections.abc import AsyncGenerator
from typing import Annotated

from anyio import CancelScope, create_task_group
from fastapi import APIRouter, HTTPException, Path, status
from fastapi.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.models.Channel import Channel
from app.streams.LiveMosaicHLS import LiveMosaicHLS
from app.streams.LiveMosaicStream import LiveMosaicStream, MosaicQuality


router = APIRouter(
    tags = ['Streams'],
    prefix = '/api/streams/mosaic',
)


async def GetMosaicChannels() -> list[Channel]:
    """
    合成画面の配置順で地デジの主サービスを取得する。

    Args:
        なし

    Returns:
        list[Channel]: リモコン番号順の最大9局
    """

    # 放送休止中の主サービスも枠に残し、リモコン番号順で位置が変わらないようにする
    channels = await (
        Channel.filter(type='GR', is_watchable=True, is_subchannel=False, is_radiochannel=False)
        .order_by('remocon_id', 'channel_number', 'display_channel_id')
        .limit(9)
    )
    if not channels:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='No terrestrial TV channels are available')
    return channels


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

    channels = await GetMosaicChannels()
    return MosaicStreamingResponse(LiveMosaicStream.subscribe(quality, channels))


@router.get(
    '/{quality}/hls/master.m3u8',
    summary = 'ライブ合成 HLS マスタープレイリスト API',
    response_class = Response,
    responses = {200: {'content': {'application/vnd.apple.mpegurl': {}}}},
)
async def LiveMosaicHLSMasterPlaylistAPI(
    quality: Annotated[MosaicQuality, Path(description='合成映像の出力画質。')],
) -> Response:
    """
    合成映像1本と、視聴者ごとに切り替えられる局別音声を案内する。

    Args:
        quality (MosaicQuality): 合成映像の出力画質

    Returns:
        Response: HLS マスタープレイリスト
    """

    session = LiveMosaicHLS.getOrStart(quality, await GetMosaicChannels())
    playlist = await session.masterPlaylist()
    if playlist is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail='The mosaic HLS stream could not start',
            headers={'Retry-After': '2', 'Cache-Control': 'no-store'},
        )
    return Response(playlist, media_type='application/vnd.apple.mpegurl', headers={'Cache-Control': 'no-store'})


@router.get(
    '/{quality}/hls/{session_id}/{filename}',
    summary = 'ライブ合成 HLS メディア API',
    response_class = Response,
    responses = {200: {'content': {'application/vnd.apple.mpegurl': {}, 'video/mp4': {}, 'audio/mp4': {}}}},
)
async def LiveMosaicHLSMediaAPI(
    quality: Annotated[MosaicQuality, Path(description='合成映像の出力画質。')],
    session_id: Annotated[str, Path(pattern=r'^[0-9a-f]{32}$', description='合成配信のセッション ID。')],
    filename: Annotated[str, Path(
        pattern=r'^(?:index_(?:video|audio[0-8])\.m3u8|init_(?:video|audio[0-8])\.mp4|segment_(?:video|audio[0-8])_[0-9]{9,}\.m4s)$',
        description='プレイリストが参照するメディアファイル名。',
    )],
) -> Response:
    """
    現在のメディアプレイリスト、初期化セグメント、または映像・音声セグメントを返す。

    Args:
        quality (MosaicQuality): 合成映像の出力画質
        session_id (str): マスタープレイリストが指定したセッション ID
        filename (str): プレイリストが参照するファイル名

    Returns:
        Response: メディアファイル
    """

    content = await LiveMosaicHLS.readMedia(quality, session_id, filename)
    if content is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail='The mosaic HLS media is no longer available',
            headers={'Cache-Control': 'no-store'},
        )
    if filename.endswith('.m3u8'):
        media_type = 'application/vnd.apple.mpegurl'
    else:
        media_type = 'audio/mp4' if '_audio' in filename else 'video/mp4'
    return Response(content, media_type=media_type, headers={'Cache-Control': 'no-store'})
