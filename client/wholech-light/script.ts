import './style.scss';

import mpegts from 'mpegts.js';

import type { ILiveChannel, ILiveChannelsList } from '@/services/Channels';

import Utils, { PlayerUtils } from '@/utils';
import { MoveWholechFocus } from '@/utils/WholechFocus';
import { StartWholechPlayback, SwitchWholechStream } from '@/utils/WholechPlayback';
import {
    ApplyWholechTableMode,
    LoadWholechKeepDisplay,
    LoadWholechTableMode,
    LoadWholechTunedChannel,
    ResumeWholechPlaybackOnGesture,
    SaveWholechKeepDisplay,
    SaveWholechTunedChannel,
} from '@/utils/WholechSettings';


// 組み込みプレイヤーと同様の仕組みとして、再生開始前に確保する再生バッファ (秒単位)
// ネットワーク種別に応じて、通常で 1.5 秒、安定重視で 4 秒程度の遅延を許容する
const LIVE_PLAYBACK_BUFFER_SECONDS = 1.5;
const LIVE_PLAYBACK_BUFFER_SECONDS_STABLE = 4.0;

// UI制御クラス
class UIController {
    wrap: HTMLElement;
    chList: HTMLElement;
    control: HTMLElement;
    tileSplitBtn: HTMLButtonElement;
    keepDisplaySw: HTMLInputElement;
    tableModeSw: HTMLInputElement;
    fullscreenBtn: HTMLButtonElement;
    highQualitySw: HTMLInputElement;
    hideTimer: ReturnType<typeof setTimeout> | null;
    delayHideTimer: ReturnType<typeof setTimeout> | null;
    onTuning: (ch: number | 'up' | 'down') => void;
    onTileSplitClick: () => void;
    onHighQualityToggle: () => void;

    constructor(wrap: HTMLElement, chList: HTMLElement, control: HTMLElement,  tileSplitBtn: HTMLButtonElement, keepDisplaySw: HTMLInputElement, tableModeSw: HTMLInputElement, fullscreenBtn: HTMLButtonElement, highQualitySw: HTMLInputElement) {
        this.wrap = wrap;
        this.chList = chList;
        this.control = control;
        this.tileSplitBtn = tileSplitBtn;
        this.keepDisplaySw = keepDisplaySw;
        this.tableModeSw = tableModeSw;
        this.fullscreenBtn = fullscreenBtn;
        this.highQualitySw = highQualitySw;
        this.hideTimer = null;
        this.delayHideTimer = null;
        this.onTuning = () => {};
        this.onTileSplitClick = () => {};
        this.onHighQualityToggle = () => {};
    }

    init(): void {
        this.setupEventListeners();
        this.showAndHide();
    }

    setupEventListeners(): void {
        const showAndHide = () => this.showAndHide();
        window.addEventListener('pointerdown', showAndHide);
        window.addEventListener('pointermove', showAndHide);
        window.addEventListener('scroll', showAndHide);
        this.keepDisplaySw.addEventListener('change', showAndHide);

        // 表示固定は保存済みの状態で開始し、切り替えるたびに保存する
        this.keepDisplaySw.checked = LoadWholechKeepDisplay();
        this.keepDisplaySw.addEventListener('change', () => SaveWholechKeepDisplay(this.keepDisplaySw.checked));

        // テーブルモードは保存済みの状態で開始し、切り替えるたびに保存する
        this.tableModeSw.checked = LoadWholechTableMode();
        ApplyWholechTableMode(this.tableModeSw.checked);
        this.tableModeSw.addEventListener('change', () => ApplyWholechTableMode(this.tableModeSw.checked));

        window.addEventListener('keydown', (e: KeyboardEvent) => this.handleKeydown(e, showAndHide));

        this.tileSplitBtn.addEventListener('click', () => this.onTileSplitClick());
        this.highQualitySw.addEventListener('change', () => this.onHighQualityToggle());

        window.addEventListener('scroll', () => this.handleScroll());
    }

    handleKeydown(e: KeyboardEvent, showAndHide: () => void): void {
        const keyName = e.key;
        const activeElem = document.activeElement as HTMLElement;
        const activeChFrame = activeElem && activeElem.classList.contains('chframe');
        switch (keyName) {
            case 'D':
            case 'd':
                this.keepDisplaySw.click();
                this.keepDisplaySw.focus();
                break;
            case 'T':
            case 't':
                this.tableModeSw.click();
                this.tableModeSw.focus();
                break;
            case 'F':
            case 'f':
                this.fullscreenBtn.click();
                this.fullscreenBtn.focus();
                break;
            case 'H':
            case 'h':
                this.highQualitySw.click();
                this.highQualitySw.focus();
                break;
            case 'V':
            case 'v':
                this.tileSplitBtn.click();
                this.tileSplitBtn.focus();
                break;
            case 'ArrowUp':
            case 'ArrowRight':
            case 'ArrowDown':
            case 'ArrowLeft':
                // IME の操作や修飾キー付きのブラウザー操作はそのまま通す
                if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                // 自動で隠れた操作ボタンを表示してから、現在の配置で移動先を探す
                showAndHide();
                MoveWholechFocus(e, keyName, this.chList);
                return;
            case 'Enter':
            case ' ':
                if (activeChFrame) {
                    activeElem.click();
                }
                break;
            case 'R':
            case 'r':
                if (activeChFrame) {
                    const reloadBtn = activeElem.querySelector('.reload') as HTMLButtonElement;
                    reloadBtn.dispatchEvent(new MouseEvent('click', { shiftKey: e.shiftKey }));
                }
                break;
            case 'PageUp':
            case 'MediaTrackNext':
                e.preventDefault();
                this.onTuning('up');
                break;
            case 'PageDown':
            case 'MediaTrackPrevious':
                e.preventDefault();
                this.onTuning('down');
                break;
        }
        const isNumKey = !isNaN(parseInt(keyName, 10));
        if (isNumKey) {
            const num = parseInt(keyName, 10);
            this.onTuning(num);
        }
        showAndHide();
    }

    handleScroll(): void {
        const getScrollBottom = (): number => {
            const body = window.document.body;
            const html = window.document.documentElement;
            const scrollTop = body.scrollTop || html.scrollTop;
            return html.scrollHeight - window.innerHeight - scrollTop;
        };
        this.control.classList.toggle('slide', getScrollBottom() <= 10);
    }

    showAndHide(): void {
        if (this.hideTimer) clearTimeout(this.hideTimer);
        if (this.delayHideTimer) clearTimeout(this.delayHideTimer);
        this.wrap.classList.remove('hide-ui', 'hide-overview', 'hide-listening-overview');
        this.hideTimer = setTimeout(() => {
            this.wrap.classList.add('hide-ui');
            const keepDisplay = this.keepDisplaySw.checked;
            const isChosen = this.chList.classList.contains('chosen');
            const shouldHideMain = keepDisplay && isChosen;
            this.wrap.classList.toggle('hide-listening-overview', shouldHideMain);
            if (keepDisplay) return;
            this.delayHideTimer = setTimeout(() => {
                this.wrap.classList.add('hide-overview');
            }, 3000);
        }, 3000);
    }

    setOnTuning(callback: (ch: number | 'up' | 'down') => void): void {
        this.onTuning = callback;
    }

    setOnTileSplitClick(callback: () => void): void {
        this.onTileSplitClick = callback;
    }

    setOnHighQualityToggle(callback: () => void): void {
        this.onHighQualityToggle = callback;
    }
}

// チャンネル管理クラス
class ChannelManager {
    channelsList: ILiveChannelsList | null;

    constructor() {
        this.channelsList = null;
    }

    async updateChannels(): Promise<void> {
        this.channelsList = await fetch(`${Utils.api_base_url}/channels`)
            .then(response => {
                if (response.status !== 200) {
                    console.log('error or no content', response.status);
                }
                return response.json();
            }).catch(e => {
                console.error('Failed to load', e);
                return null;
            });
    }

    getGR(): ILiveChannel[] {
        return this.channelsList?.GR || [];
    }

    getDisplayGR(): ILiveChannel[] {
        return this.getGR().filter(channel => channel.is_display === true);
    }
}

// チューナークラス
class Tuner {
    chList: HTMLElement;
    chFrames: ChannelFrame[];
    highQualitySw: HTMLInputElement;
    onTuned: () => void;

    constructor(chList: HTMLElement, chFrames: ChannelFrame[], highQualitySw: HTMLInputElement) {
        this.chList = chList;
        this.chFrames = chFrames;
        this.highQualitySw = highQualitySw;
        this.onTuned = () => {};
        this.highQualitySw.disabled = true;
    }

    tune(ch: number | 'up' | 'down' | 'all' | ChannelFrame): void {
        const beforeListening = this.chFrames.map(frame => frame.isListening);
        const isSingleListen = beforeListening.filter(listening => listening).length === 1;
        const listenIndex = beforeListening.indexOf(true);
        let listenPos: number | 'all' | null = null;
        if (typeof ch === 'number') {
            ch = ch === 0 ? 10 : ch;
            const foundFrameIndex = this.chFrames.findIndex(frame => frame.ch.remocon_id === ch);
            if (foundFrameIndex === -1) return;
            listenPos = foundFrameIndex;
        } else if (ch === 'up' || ch === 'down') {
            if (isSingleListen) {
                const relativeIndex = ch === 'up' ? 1 : -1;
                const index = (listenIndex + relativeIndex + this.chFrames.length) % this.chFrames.length;
                listenPos = index;
            } else {
                const focusableFrameIndex = this.chFrames.findIndex(frame => frame.focusable);
                listenPos = focusableFrameIndex;
            }
        } else if (ch === 'all') {
            listenPos = 'all';
        } else if (typeof ch === 'object') {
            const currentFrame = ch;
            const index = this.chFrames.indexOf(currentFrame);
            if (index === -1) return;
            if (!isSingleListen || listenIndex !== index) {
                listenPos = index;
            }
        }
        this.applyMuteState(listenPos);
    }

    applyMuteState(listenIndex: number | 'all' | null): void {
        const newStates = Array(this.chFrames.length).fill(false);
        const isSingleListen = typeof listenIndex === 'number';
        if (isSingleListen) {
            newStates[listenIndex] = true;
        }
        this.chFrames.forEach((frame, index) => {
            frame.isListening = newStates[index];
            if (frame.isListening) {
                frame.video.muted = false;
                frame.loadVideo();
            } else {
                frame.video.muted = true;
                frame.loadImage();
            }
            frame.elem.classList.toggle('listening', frame.isListening);
        });
        this.chList.classList.toggle('chosen', isSingleListen);
        this.highQualitySw.disabled = !isSingleListen;
        // 1チャンネルだけを選局している場合のみ保存し、全ch再生や選局解除では次回は未選局で開始する
        SaveWholechTunedChannel(isSingleListen ? this.chFrames[listenIndex].ch.id : null);
        this.onTuned();
    }

    setOnTuned(callback: () => void): void {
        this.onTuned = callback;
    }
}

// チャンネルフレームクラス
class ChannelFrame {
    ch: ILiveChannel;
    tuner: Tuner;
    elem: HTMLElement;
    img: HTMLImageElement;
    video: HTMLVideoElement;
    program: HTMLElement;
    title: HTMLElement;
    startTime: HTMLElement;
    endTime: HTMLElement;
    isListening: boolean;
    player: mpegts.Player | null;
    currentVideoQuality: '360p' | '810p';
    playbackStartup: AbortController | null;
    qualitySwitch: { quality: ChannelFrame['currentVideoQuality']; controller: AbortController } | null;

    constructor(ch: ILiveChannel, tuner: Tuner) {
        this.ch = ch;
        this.tuner = tuner;
        this.elem = null as any;
        this.img = null as any;
        this.video = null as any;
        this.program = null as any;
        this.title = null as any;
        this.startTime = null as any;
        this.endTime = null as any;
        this.isListening = false;
        this.player = null;
        this.currentVideoQuality = '360p';
        // 動画を破棄したときに、再生バッファの待機を取り消す
        this.playbackStartup = null;
        // 画質切り替え中だけ、次の画質と準備を取り消すためのコントローラーを保持する
        this.qualitySwitch = null;
        this.createElement();
        this.setupEventListeners();
        this.loadImage();
    }

    get focusable(): boolean {
        return this.elem.tabIndex === 0;
    }

    set focusable(value: boolean) {
        this.elem.tabIndex = value ? 0 : -1;
    }

    createElement(): void {
        this.elem = document.createElement('div');
        this.elem.classList.add('chframe');
        this.focusable = false;
        this.elem.innerHTML = `
        <img>
        <video playsinline controlsList="noremoteplayback" autoplay></video>
        <div class="overview">
            <div class="channel">
                <span class="channel-id">${this.ch.remocon_id}</span>
                <img class="channel-logo" src="${Utils.api_base_url}/channels/${this.ch.id}/logo" alt="${this.ch.name}">
            </div>
            <div class="program">
                <span class="program-title">${this.ch.program_present?.title ?? '(情報なし)'}</span>
                <div class="program-time">
                    <span class="program-start">${this.ch.program_present ? this.getFormattedTime(this.ch.program_present.start_time) : '--:--'}</span>
                    <span class="program-to">～</span>
                    <span class="program-end">${this.ch.program_present ? this.getFormattedTime(this.ch.program_present.end_time) : '--:--'}</span>
                </div>
            </div>
        </div>
        `;
        this.img = this.elem.querySelector('img')!;
        this.video = this.elem.querySelector('video')!;
        this.program = this.elem.querySelector('.program')!;
        this.title = this.elem.querySelector('.program-title')!;
        this.startTime = this.elem.querySelector('.program-start')!;
        this.endTime = this.elem.querySelector('.program-end')!;
    }

    setupEventListeners(): void {
        this.elem.addEventListener('click', () => this.tuner.tune(this));
        this.img.addEventListener('load', () => {
            // MJPEG のロード完了前に同じチャンネルへ戻った場合、遅れて発火した load イベントで
            // 新しく作成した動画 Player を破棄してしまわないよう、現在も画像表示中の場合だけ破棄する
            if (this.isListening === false) {
                this.unloadVideo();
            }
        });
    }

    loadImage(): void {
        // 視聴対象から外れたら、MJPEG の読み込みを待たずに HQ 切り替えを取り消す
        this.qualitySwitch?.controller.abort();
        const streamPath = `${Utils.api_base_url}/streams/live/${this.ch.display_channel_id}/360p/i-mjpeg`;
        if (this.img.getAttribute('src') === streamPath) {
            return;
        }
        this.img.src = streamPath;
    }

    unloadImage(): void {
        this.img.src = '';
    }

    loadVideo(quality: '360p' | '810p' = '360p'): void {
        if (mpegts.getFeatureList().mseLivePlayback !== true) {
            this.tuner.onTuned();
            return;
        }

        const currentPlayer = this.player;
        const bufferSeconds = PlayerUtils.getNetworkCircuitType() === 'Cellular'
            ? LIVE_PLAYBACK_BUFFER_SECONDS_STABLE
            : LIVE_PLAYBACK_BUFFER_SECONDS;
        if (currentPlayer === null) {
            // MJPEG から動画に切り替える場合は、現在の video に配信を紐付ける
            const streamPath = `${Utils.api_base_url}/streams/live/${this.ch.display_channel_id}/${quality}/mpegts`;
            const player = mpegts.createPlayer({ type: 'mse', isLive: true, url: streamPath });
            this.player = player;
            this.currentVideoQuality = quality;
            this.playbackStartup = new AbortController();
            player.attachMediaElement(this.video);

            // 動画のロード完了前に画像表示へ戻った場合は、新しく読み込み始めた MJPEG を解除しない
            const { signal } = this.playbackStartup;
            this.video.addEventListener('loadeddata', () => {
                if (this.isListening) this.unloadImage();
            }, { once: true, signal });
            StartWholechPlayback(this.video, signal, bufferSeconds);
            player.load();
            return;
        }

        // 選局や HQ トグルの連打で目標画質が変わった場合は、準備中の配信だけを取り消す
        if (quality === this.qualitySwitch?.quality) return;
        this.qualitySwitch?.controller.abort();
        if (quality === this.currentVideoQuality) {
            // MJPEG のロード完了前に同じチャンネルへ戻った場合は、既に表示できる動画を維持する
            if (this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) this.unloadImage();
            return;
        }

        const controller = new AbortController();
        this.qualitySwitch = { quality, controller };
        const streamPath = `${Utils.api_base_url}/streams/live/${this.ch.display_channel_id}/${quality}/mpegts`;
        SwitchWholechStream(this.video, streamPath, controller, bufferSeconds, (video, player) => {
            this.playbackStartup?.abort();
            this.playbackStartup = null;
            this.qualitySwitch = null;
            this.video = video;
            this.player = player;
            this.currentVideoQuality = quality;
            this.unloadImage();
            currentPlayer.destroy();
        }, () => {
            this.qualitySwitch = null;
        }, () => {
            this.tuner.onTuned();
        });
    }

    unloadVideo(): void {
        this.qualitySwitch?.controller.abort();
        this.playbackStartup?.abort();
        this.playbackStartup = null;

        // 破棄処理中に新しい Player が this.player に入っても巻き込まないよう、先に参照を切り離す
        const player = this.player;
        this.player = null;
        player?.destroy();
    }

    updateProgramInfo(ch: ILiveChannel): void {
        const programMetaElems = {
            title: this.title,
            startTime: this.startTime,
            endTime: this.endTime
        };
        const diffFrom = Object.values(programMetaElems).map(elem => elem.textContent);
        const diffTo = [
            ch.program_present?.title ?? '(情報なし)',
            ch.program_present ? this.getFormattedTime(ch.program_present.start_time) : '--:--',
            ch.program_present ? this.getFormattedTime(ch.program_present.end_time) : '--:--'
        ];
        const changed = diffFrom.toString() !== diffTo.toString();
        if (changed) {
            const html = `
            <span class="program-title">${ch.program_present?.title ?? '(情報なし)'}</span>
            <div class="program-time">
                <span class="program-start">${ch.program_present ? this.getFormattedTime(ch.program_present.start_time) : '--:--'}</span>
                <span class="program-to">～</span>
                <span class="program-end">${ch.program_present ? this.getFormattedTime(ch.program_present.end_time) : '--:--'}</span>
            </div>
            `;
            this.program.innerHTML = html;
        }
    }

    getFormattedTime(str: string): string {
        return new Date(str).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
}

// フルスクリーン制御クラス
class FullscreenController {
    fullscreenBtn: HTMLButtonElement;

    constructor(fullscreenBtn: HTMLButtonElement) {
        this.fullscreenBtn = fullscreenBtn;
        this.init();
    }

    init(): void {
        this.fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
        document.addEventListener('fullscreenchange', () => this.handleFullscreenChange());
    }

    toggleFullscreen(): void {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen()
                .catch((err) => {
                    alert('ご利用のブラウザは全画面表示に対応していません' + (err as Error).name);
                });
        } else {
            document.exitFullscreen();
        }
    }

    handleFullscreenChange(): void {
        // ボタン内のラベルを消さないよう、innerHTML ごと置き換えずにアイコンとラベルの文字だけを書き換える
        const icon = this.fullscreenBtn.querySelector<HTMLElement>('.material-icons')!;
        const label = this.fullscreenBtn.querySelector<HTMLElement>('.btn-label')!;
        if (document.fullscreenElement) {
            screen.orientation?.lock('landscape').catch(() => {});
            icon.textContent = 'fullscreen_exit';
            label.textContent = '全画面終了';
            this.fullscreenBtn.title = '全画面表示を終了(F)';
        } else {
            screen.orientation?.unlock();
            icon.textContent = 'fullscreen';
            label.textContent = '全画面';
            this.fullscreenBtn.title = '全画面表示(F)';
        }
    }
}

// メインアプリクラス
class App {
    wrap: HTMLElement;
    chList: HTMLElement;
    control: HTMLElement;
    tileSplitBtn: HTMLButtonElement;
    keepDisplaySw: HTMLInputElement;
    tableModeSw: HTMLInputElement;
    fullscreenBtn: HTMLButtonElement;
    highQualitySw: HTMLInputElement;
    uiController: UIController;
    channelManager: ChannelManager;
    chFrames: ChannelFrame[];
    tuner: Tuner;
    fullscreenController: FullscreenController;


    constructor() {
        this.wrap = document.getElementById('wrap')!;
        this.chList = document.getElementById('chlist')!;
        this.control = document.getElementById('control')!;
        this.tileSplitBtn = document.getElementById('tile-split-view') as HTMLButtonElement;
        this.keepDisplaySw = document.getElementById('keepshowsw') as HTMLInputElement;
        this.tableModeSw = document.getElementById('table-mode-sw') as HTMLInputElement;
        this.fullscreenBtn = document.getElementById('fsbutton') as HTMLButtonElement;
        this.highQualitySw = document.getElementById('high-quality-sw') as HTMLInputElement;

        this.uiController = new UIController(this.wrap, this.chList, this.control, this.tileSplitBtn, this.keepDisplaySw, this.tableModeSw, this.fullscreenBtn, this.highQualitySw);
        this.channelManager = new ChannelManager();
        this.chFrames = [];
        this.tuner = new Tuner(this.chList, this.chFrames, this.highQualitySw);
        this.fullscreenController = new FullscreenController(this.fullscreenBtn);
    }

    applyHighQualityMode(): void {
        const listeningFrame = this.chFrames.find((frame) => frame.isListening === true);
        if (listeningFrame === undefined) return;
        const quality = this.highQualitySw.checked ? '810p' : '360p';
        listeningFrame.loadVideo(quality);
    }

    async init(): Promise<void> {
        await this.channelManager.updateChannels();
        this.createChannelFrames();
        this.tuner.setOnTuned(() => {
            const frame = this.chFrames.find(frame => frame.isListening);
            this.highQualitySw.checked = frame?.player != null &&
                (frame.qualitySwitch?.quality ?? frame.currentVideoQuality) === '810p';
        });
        this.uiController.setOnTuning((ch) => this.tuner.tune(ch));
        this.uiController.setOnTileSplitClick(() => this.tuner.tune('all'));
        this.uiController.setOnHighQualityToggle(() => this.applyHighQualityMode());
        this.restoreTunedChannel();
        this.uiController.init();
        this.startPeriodicUpdate();
    }

    restoreTunedChannel(): void {
        // 前回選局していたチャンネルが表示対象に残っている場合だけ、そのチャンネルを選局した状態で開始する
        const channelId = LoadWholechTunedChannel();
        const frame = this.chFrames.find(frame => frame.ch.id === channelId);
        if (frame === undefined) return;
        this.tuner.tune(frame);
        // 自動再生制限で音声付きの再生が止められた場合は、最初の操作で再生を始める
        ResumeWholechPlaybackOnGesture(() => this.chFrames.filter(frame => frame.isListening).map(frame => frame.video));
    }

    createChannelFrames(): void {
        this.channelManager.getDisplayGR().forEach((ch, index) => {
            const chFrame = new ChannelFrame(ch, this.tuner);
            this.chFrames.push(chFrame);
            if (index === 0) {
                chFrame.focusable = true;
            }
            this.chList.appendChild(chFrame.elem);
        });
    }

    startPeriodicUpdate(): void {
        setInterval(async () => {
            await this.channelManager.updateChannels();
            this.channelManager.getDisplayGR().forEach((ch, index) => {
                if (this.chFrames[index]) {
                    this.chFrames[index].updateProgramInfo(ch);
                }
            });
        }, 30 * 1000);
    }
}

// アプリ起動
const app = new App();
app.init();
