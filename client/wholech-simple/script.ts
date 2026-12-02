import './style.scss';

import mpegts from 'mpegts.js';

import type { ILiveChannelsList } from '@/services/Channels';

import Utils from '@/utils/Utils';
import { MoveWholechFocus } from '@/utils/WholechFocus';



const video = document.querySelector<HTMLVideoElement>('#video')!;
const channels = document.querySelector<HTMLDivElement>('#channels')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const showInfoButton = document.querySelector<HTMLButtonElement>('#show-info')!;
const fullscreenButton = document.querySelector<HTMLButtonElement>('#fullscreen')!;
const fullscreenIcon = fullscreenButton.querySelector<HTMLElement>('.material-icons')!;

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

                // 他の視聴画面と同じ位置に、リモコン番号と局ロゴをまとめて表示する
                const station = document.createElement('div');
                station.className = 'channel__station';
                station.title = channel.name;

                const remocon = document.createElement('span');
                remocon.textContent = String(channel.remocon_id);

                const logo = document.createElement('img');
                logo.className = 'channel__logo';
                logo.src = `${Utils.api_base_url}/channels/${channel.id}/logo`;
                logo.alt = channel.name;
                station.append(remocon, logo);

                const program = document.createElement('span');
                program.className = 'channel__program';
                tile.append(station, program);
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

// 映像に重ねる局と番組の情報を、フェードで表示・非表示にする
showInfoButton.addEventListener('click', () => {
    const isHidden = channels.classList.toggle('channels--hidden');
    channels.setAttribute('aria-hidden', String(isHidden));
    showInfoButton.setAttribute('aria-pressed', String(!isHidden));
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
    const isFullscreen = document.fullscreenElement !== null;
    fullscreenIcon.textContent = isFullscreen ? 'fullscreen_exit' : 'fullscreen';
    fullscreenButton.title = isFullscreen ? '全画面表示を終了(F)' : '全画面表示(F)';
    fullscreenButton.setAttribute('aria-pressed', String(isFullscreen));
});

window.addEventListener('keydown', (event) => {
    // IME の変換中や、ブラウザーのショートカットとの組み合わせでは動作させない
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;

    // 他の視聴画面と同様に、方向キーでも操作ボタンへフォーカスを移動できるようにする
    const key = event.key;
    if (key === 'ArrowUp' || key === 'ArrowRight' || key === 'ArrowDown' || key === 'ArrowLeft') {
        if (!event.shiftKey) MoveWholechFocus(event, key, channels);
        return;
    }

    // キーを押し続けた場合の連続切り替えは防ぐ
    const button = key.toLowerCase() === 'd' ? showInfoButton : key.toLowerCase() === 'f' ? fullscreenButton : null;
    if (!button || event.repeat) return;
    event.preventDefault();
    button.focus();
    button.click();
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
