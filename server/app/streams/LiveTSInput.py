import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

import aiohttp

from app.config import Config
from app.constants import API_REQUEST_HEADERS
from app.models.Channel import Channel
from app.utils import GetMirakurunAPIEndpointURL
from app.utils.edcb.EDCBTuner import EDCBTuner
from app.utils.edcb.PipeStreamReader import PipeStreamReader


def UsesMirakurunLiveInput() -> bool:
    """
    ライブ視聴時の受信バックエンドを判定する。

    Args:
        なし

    Returns:
        bool: Mirakurun / mirakc から受信する場合は True
    """

    general = Config().general
    return general.backend == 'Mirakurun' or general.always_receive_tv_from_mirakurun


async def OpenMirakurunServiceStream(session: aiohttp.ClientSession, channel: Channel) -> aiohttp.ClientResponse:
    """
    通常視聴とマルチ画面で共通のライブ視聴優先度でサービス TS に接続する。

    Args:
        session (aiohttp.ClientSession): 呼び出し元がライフサイクルを管理する HTTP セッション
        channel (Channel): 受信するチャンネル

    Returns:
        aiohttp.ClientResponse: 呼び出し元が HTTP ステータスを判定するストリーミングレスポンス
    """

    # Mirakurun 形式のサービス ID は、5桁の NID と SID を連結したもの
    service_id = channel.network_id * 100_000 + channel.service_id
    return await session.get(
        url = GetMirakurunAPIEndpointURL(f'/api/services/{service_id}/stream'),
        headers = {**API_REQUEST_HEADERS, 'X-Mirakurun-Priority': '0'},
        timeout = aiohttp.ClientTimeout(connect=15, sock_connect=15, sock_read=15),
    )


@asynccontextmanager
async def OpenMosaicTSInput(
    channel: Channel, owner_id: str, use_mirakurun: bool,
) -> AsyncGenerator[asyncio.StreamReader | PipeStreamReader | aiohttp.StreamReader, None]:
    """
    1枠に対応する独立した受信セッションを管理する。

    Args:
        channel (Channel): 受信するチャンネル
        owner_id (str): EDCB チューナーを所有する合成セッション内の一意な ID
        use_mirakurun (bool): Mirakurun / mirakc から受信するか

    Returns:
        AsyncGenerator: 受信中の放送 TS を読み取るリーダー
    """

    # Mirakurun / mirakc では HTTP セッションを閉じるとチューナーが解放される
    if use_mirakurun:
        async with aiohttp.ClientSession() as session:
            async with await OpenMirakurunServiceStream(session, channel) as response:
                response.raise_for_status()
                yield response.content
        return

    # EDCB のチューナーは同じ管理クラスで確保し、ソケットと名前付きパイプの両方に対応する
    if channel.transport_stream_id is None:
        raise OSError('Missing transport stream ID')

    tuner = EDCBTuner.getOrCreate(owner_id)
    try:
        if not await tuner.setChannel(channel.network_id, channel.service_id, channel.transport_stream_id, owner_id):
            raise OSError('EDCB tuner is unavailable')
        if not tuner.lock(owner_id):
            raise OSError('Failed to lock the EDCB tuner')

        reader = await tuner.connect(owner_id)
        if reader is None:
            raise OSError('Failed to connect to the EDCB tuner')
        yield reader
    finally:
        # 途中で接続に失敗・キャンセルしても、視聴セッションごとチューナーを解放する
        try:
            await asyncio.wait_for(tuner.disconnect(owner_id), timeout=3)
        finally:
            await tuner.close(owner_id)
