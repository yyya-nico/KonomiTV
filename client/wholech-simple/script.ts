import './style.scss';

import mpegts from 'mpegts.js';

import type { ILiveChannelsList } from '@/services/Channels';

import Utils, { dayjs } from '@/utils';
import { MoveWholechFocus } from '@/utils/WholechFocus';
import {
    ApplyWholechTableMode,
    LoadWholechKeepDisplay,
    LoadWholechTableMode,
    SaveWholechKeepDisplay,
} from '@/utils/WholechSettings';



const video = document.querySelector<HTMLVideoElement>('#video')!;
const channels = document.querySelector<HTMLDivElement>('#channels')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const showInfoButton = document.querySelector<HTMLButtonElement>('#show-info')!;
const tableModeButton = document.querySelector<HTMLButtonElement>('#table-mode')!;
const fullscreenButton = document.querySelector<HTMLButtonElement>('#fullscreen')!;
const fullscreenIcon = fullscreenButton.querySelector<HTMLElement>('.material-icons')!;
const fullscreenLabel = fullscreenButton.querySelector<HTMLElement>('.btn-label')!;
const UI_HIDE_MS = 3000;

// ページを離れたときに、合成配信の HTTP 接続と番組情報の取得を終了する
let player: mpegts.Player | null = null;
let channelUpdates: AbortController | null = null;

// 既存版と同じく、操作部と番組情報を別々のタイミングで隠す
let controlsHideTimer: number | undefined;
let overviewHideTimer: number | undefined;

function showUI(): void {
    window.clearTimeout(controlsHideTimer);
    window.clearTimeout(overviewHideTimer);
    document.body.classList.remove('hide-ui');
    channels.classList.remove('channels--hidden');
    controlsHideTimer = window.setTimeout(() => document.body.classList.add('hide-ui'), UI_HIDE_MS);

    // 常に表示が有効なときは、操作部だけを自動で隠す
    if (showInfoButton.getAttribute('aria-pressed') !== 'true') {
        overviewHideTimer = window.setTimeout(() => channels.classList.add('channels--hidden'), UI_HIDE_MS * 2);
    }
}

function resizeProgramTitles(): void {
    // フォーカスとホバーのどちらでも全文まで展開できるよう、折り返し後の高さを求めておく
    const titles = Array.from(channels.querySelectorAll<HTMLElement>('.channel__program-title'));
    const heights = titles.map(title => title.scrollHeight);
    titles.forEach((title, index) => {
        title.closest<HTMLElement>('.chframe')?.style.setProperty('--expanded-title-height', `${heights[index]}px`);
    });
}

async function updateProgramInfo(signal: AbortSignal): Promise<void> {
    try {
        const response = await fetch(`${Utils.api_base_url}/channels`, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data: ILiveChannelsList = await response.json();
        if (signal.aborted) return;

        // 再生開始時は合成 API と同じ条件・順序で表示対象の地デジ局を選ぶ
        if (!channels.hasChildNodes()) {
            const terrestrial = data.GR.filter(channel => channel.is_display);
            terrestrial.sort((a, b) => a.remocon_id - b.remocon_id ||
                a.channel_number.localeCompare(b.channel_number) || a.display_channel_id.localeCompare(b.display_channel_id));
            for (const channel of terrestrial.slice(0, 9)) {
                const tile = document.createElement('div');
                tile.className = 'channel chframe';
                tile.dataset.channelId = channel.id;
                tile.dataset.remoconId = String(channel.remocon_id);
                // 既存版と同じく Tab の入口は1枠にして、そこから方向キーで各枠に移動する
                tile.tabIndex = channels.hasChildNodes() ? -1 : 0;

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

                const program = document.createElement('div');
                program.className = 'channel__program';

                const programTitle = document.createElement('span');
                programTitle.className = 'channel__program-title';

                const programTime = document.createElement('span');
                programTime.className = 'channel__program-time';
                program.append(programTitle, programTime);
                tile.append(station, program);
                channels.append(tile);
            }
        }

        // 合成配信中は枠の位置が固定なので、局 ID ごとに番組名と放送時刻を更新する
        const byId = new Map(data.GR.map(channel => [channel.id, channel]));
        for (const tile of channels.querySelectorAll<HTMLElement>('.channel')) {
            const programTitle = tile.querySelector<HTMLElement>('.channel__program-title')!;
            const programTime = tile.querySelector<HTMLElement>('.channel__program-time')!;
            const currentProgram = byId.get(tile.dataset.channelId!)?.program_present ?? null;
            programTitle.textContent = programTitle.title = currentProgram?.title || '番組情報なし';

            // 番組情報がない場合や放送時刻が未定の場合は、該当する時刻を --:-- で示す
            const hasStartTime = currentProgram !== null && currentProgram.start_time !== '2000-01-01T00:00:00+09:00';
            const startTime = hasStartTime ? dayjs(currentProgram.start_time).tz('Asia/Tokyo').format('HH:mm') : '--:--';
            const endTime = hasStartTime && Number.isFinite(currentProgram.duration)
                ? dayjs(currentProgram.end_time).tz('Asia/Tokyo').format('HH:mm') : '--:--';
            programTime.textContent = `${startTime} ～ ${endTime}`;
        }
        resizeProgramTitles();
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

function stopPlayback(): void {
    const currentPlayer = player;
    player = null;
    currentPlayer?.destroy();
}

function showPlaybackError(): void {
    stopPlayback();
    status.textContent = '合成配信を再生できませんでした。';
    status.hidden = false;
}

function startPlayback(): void {
    // 配信への接続ごとに局構成を取り直す。R キーでの再接続にも新しい局構成を反映する
    channelUpdates?.abort();
    channels.replaceChildren();
    channelUpdates = new AbortController();
    void updateProgramInfo(channelUpdates.signal);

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

// D はその場で表示を消すスイッチではなく、番組情報を自動で隠すかどうかの設定
showInfoButton.addEventListener('click', () => {
    const keepShowing = showInfoButton.getAttribute('aria-pressed') !== 'true';
    showInfoButton.setAttribute('aria-pressed', String(keepShowing));
    SaveWholechKeepDisplay(keepShowing);
    showUI();
});
// 表示固定は保存済みの状態で開始する
showInfoButton.setAttribute('aria-pressed', String(LoadWholechKeepDisplay()));

// テーブルモードは保存済みの状態で開始し、切り替えるたびに保存する
function setTableMode(enabled: boolean): void {
    tableModeButton.setAttribute('aria-pressed', String(enabled));
    ApplyWholechTableMode(enabled);
    // 番組名の文字サイズが変わるため、展開時の高さを測り直す
    resizeProgramTitles();
}
setTableMode(LoadWholechTableMode());

tableModeButton.addEventListener('click', () => {
    setTableMode(tableModeButton.getAttribute('aria-pressed') !== 'true');
    showUI();
});

window.addEventListener('pointerdown', showUI);
window.addEventListener('pointermove', showUI);
window.addEventListener('resize', resizeProgramTitles);

channels.addEventListener('focusin', (event) => {
    const tile = (event.target as HTMLElement).closest<HTMLElement>('.chframe');
    if (!tile) return;
    // ポインターで別の枠をフォーカスした場合も、次回の Tab 移動はその枠から始める
    const tabStop = channels.querySelector<HTMLElement>('.chframe[tabindex="0"]');
    if (tabStop && tabStop !== tile) tabStop.tabIndex = -1;
    tile.tabIndex = 0;
    showUI();
});

channels.addEventListener('click', (event) => {
    const tile = (event.target as HTMLElement).closest<HTMLElement>('.chframe');
    if (!tile) return;
    tile.focus();
    showUI();
});

fullscreenButton.addEventListener('click', async () => {
    try {
        // 番組情報と操作ボタンも含めて全画面にする。端末の向きは fullscreenchange で横向きに固定する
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
    // 全画面表示中は他の全チャンネル視聴ページと同様に画面の向きを横に固定し、終了時に固定を解除する
    // Screen Orientation API 非対応の環境や、固定が許可されない環境 (デスクトップなど) ではエラーを無視する
    if (isFullscreen) {
        screen.orientation?.lock('landscape').catch(() => {});
    } else {
        screen.orientation?.unlock();
    }
    fullscreenIcon.textContent = isFullscreen ? 'fullscreen_exit' : 'fullscreen';
    fullscreenLabel.textContent = isFullscreen ? '全画面終了' : '全画面';
    fullscreenButton.title = isFullscreen ? '全画面表示を終了(F)' : '全画面表示(F)';
    fullscreenButton.setAttribute('aria-pressed', String(isFullscreen));
});

window.addEventListener('keydown', (event) => {
    // IME の変換中や、ブラウザーのショートカットとの組み合わせでは動作させない
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    showUI();

    // 他の視聴画面と同様に、方向キーでチャンネル枠と操作ボタンへ移動する
    const key = event.key;
    if (key === 'ArrowUp' || key === 'ArrowRight' || key === 'ArrowDown' || key === 'ArrowLeft') {
        if (!event.shiftKey) MoveWholechFocus(event, key, channels);
        return;
    }

    // Enter / Space はマウスのクリックと同様に、フォーカス中の枠の番組情報を表示する
    const active = document.activeElement;
    if ((key === 'Enter' || key === ' ') && active instanceof HTMLElement && active.matches('.chframe')) {
        event.preventDefault();
        if (!event.repeat) active.click();
        return;
    }

    // 合成映像の配置は固定なので、選局キーで対応するチャンネル枠にフォーカスを移す
    if (/^[0-9]$/.test(key)) {
        const remoconId = key === '0' ? '10' : key;
        const tile = channels.querySelector<HTMLElement>(`.chframe[data-remocon-id="${remoconId}"]`);
        if (!tile) return;
        event.preventDefault();
        tile.focus();
        return;
    }
    if (key === 'PageUp' || key === 'PageDown' || key === 'MediaTrackNext' || key === 'MediaTrackPrevious') {
        const tiles = Array.from(channels.querySelectorAll<HTMLElement>('.chframe'));
        if (!tiles.length) return;
        event.preventDefault();
        const currentIndex = tiles.findIndex(tile => tile === active);
        const step = key === 'PageUp' || key === 'MediaTrackNext' ? 1 : -1;
        const next = currentIndex === -1
            ? tiles.find(tile => tile.tabIndex === 0) ?? tiles[0]
            : tiles[(currentIndex + step + tiles.length) % tiles.length];
        next.focus();
        return;
    }

    // R の再読み込みは全枠で共有する合成配信に対して行い、Shift+R は読み込みを停止する
    if (key.toLowerCase() === 'r') {
        event.preventDefault();
        if (event.repeat) return;
        stopPlayback();
        if (event.shiftKey) {
            status.textContent = '配信を停止しました。';
            status.hidden = false;
        } else {
            startPlayback();
        }
        return;
    }

    // キーを押し続けた場合の連続切り替えは防ぐ
    const lowerKey = key.toLowerCase();
    const button = lowerKey === 'd' ? showInfoButton : lowerKey === 't' ? tableModeButton : lowerKey === 'f' ? fullscreenButton : null;
    if (!button || event.repeat) return;
    event.preventDefault();
    button.focus();
    button.click();
});

video.addEventListener('playing', () => { status.hidden = true; });

window.addEventListener('pageshow', () => {
    // 戻る・進むで復元された場合も、配信と番組情報を取り直す
    startPlayback();
    showUI();
});

window.addEventListener('pagehide', () => {
    window.clearTimeout(controlsHideTimer);
    window.clearTimeout(overviewHideTimer);
    channelUpdates?.abort();
    stopPlayback();
});
