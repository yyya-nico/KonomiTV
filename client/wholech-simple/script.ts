import './style.scss';

import mpegts from 'mpegts.js';

import type { ILiveChannelsList } from '@/services/Channels';

import Utils from '@/utils/Utils';



const video = document.querySelector<HTMLVideoElement>('#video')!;
const channels = document.querySelector<HTMLDivElement>('#channels')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const showInfoButton = document.querySelector<HTMLButtonElement>('#show-info')!;
const fullscreenButton = document.querySelector<HTMLButtonElement>('#fullscreen')!;

// ページを離れたときに、合成配信の HTTP 接続と番組情報の取得を終了する
let player: mpegts.Player | null = null;
let channelUpdates: AbortController | null = null;

async function updateProgramInfo(signal: AbortSignal): Promise<void> {
    try {
        const response = await fetch(`${Utils.api_base_url}/channels`, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: ILiveChannelsList = await response.json();
        if (signal.aborted) return;

        // 合成 API と同じ条件・順序で地デジの主サービスを選ぶ。休止中でも枠は詰めない
        const terrestrial = data.GR.filter(channel => channel.is_watchable && !channel.is_subchannel && !channel.is_radiochannel);
        if (!channels.hasChildNodes()) {
            terrestrial.sort((a, b) => a.remocon_id - b.remocon_id ||
                a.channel_number.localeCompare(b.channel_number) || a.display_channel_id.localeCompare(b.display_channel_id));
            for (const channel of terrestrial.slice(0, 9)) {
                const tile = document.createElement('div');
                tile.className = 'channel';
                tile.dataset.channelId = channel.id;

                const name = document.createElement('span');
                name.className = 'channel__name';
                name.textContent = name.title = channel.name;

                const program = document.createElement('span');
                program.className = 'channel__program';
                tile.append(name, program);
                channels.append(tile);
            }
        }

        // 合成配信中は枠の位置が固定なので、局 ID ごとに番組名だけ更新する
        const byId = new Map(terrestrial.map(channel => [channel.id, channel]));
        for (const tile of channels.querySelectorAll<HTMLElement>('.channel')) {
            const program = tile.querySelector<HTMLElement>('.channel__program')!;
            const channel = byId.get(tile.dataset.channelId!);
            program.textContent = program.title = channel?.program_present?.title || '番組情報なし';
        }
    } catch (error) {
        // 一時的な取得失敗では直前の表示を保ち、次回の更新を待つ
        if (!signal.aborted) console.error('Failed to load mosaic program info', error);
    }

    // 応答に時間がかかっても、複数の番組情報リクエストを同時に走らせない
    if (!signal.aborted) {
        const timer = window.setTimeout(() => {
            signal.removeEventListener('abort', cancelUpdate);
            void updateProgramInfo(signal);
        }, 30_000);
        const cancelUpdate = () => window.clearTimeout(timer);
        signal.addEventListener('abort', cancelUpdate, { once: true });
    }
}

function showPlaybackError(): void {
    const failedPlayer = player;
    player = null;
    failedPlayer?.destroy();
    status.textContent = '合成配信を再生できませんでした。';
    status.hidden = false;
}

function startPlayback(): void {
    if (mpegts.getFeatureList().mseLivePlayback !== true) {
        status.textContent = 'このブラウザーは MPEG-TS ライブ再生に対応していません。';
        status.hidden = false;
        return;
    }

    // 1080p の合成映像を 1 本だけ受信する。MPEG-TS 版の API は映像のみを配信する
    status.textContent = '配信を読み込んでいます…';
    status.hidden = false;
    try {
        player = mpegts.createPlayer({
            type: 'mpegts',
            isLive: true,
            hasAudio: false,
            url: `${Utils.api_base_url}/streams/mosaic/1080p/mpegts`,
        }, { autoCleanupSourceBuffer: true });
        player.on(mpegts.Events.ERROR, showPlaybackError);
        player.attachMediaElement(video);
        player.load();
    } catch {
        showPlaybackError();
    }
}

// 操作部は固定し、画面表示ボタンで映像に重ねる局名・番組名だけを切り替える
showInfoButton.addEventListener('click', () => {
    channels.hidden = !channels.hidden;
    showInfoButton.setAttribute('aria-pressed', String(!channels.hidden));
});

fullscreenButton.addEventListener('click', async () => {
    try {
        // 番組情報と操作ボタンも含めて全画面にする。端末の向きは変更しない
        if (document.fullscreenElement === null) {
            await document.documentElement.requestFullscreen();
        } else {
            await document.exitFullscreen();
        }
    } catch {
        window.alert('全画面表示に切り替えられませんでした。');
    }
});

document.addEventListener('fullscreenchange', () => {
    fullscreenButton.setAttribute('aria-pressed', String(document.fullscreenElement !== null));
});
video.addEventListener('playing', () => { status.hidden = true; });

window.addEventListener('pageshow', () => {
    // 戻る・進むで復元された場合も、配信と番組情報を取り直す
    channels.replaceChildren();
    channelUpdates = new AbortController();
    void updateProgramInfo(channelUpdates.signal);
    startPlayback();
});

window.addEventListener('pagehide', () => {
    channelUpdates?.abort();
    player?.destroy();
    player = null;
});
