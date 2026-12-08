import './style.scss';

import mpegts from 'mpegts.js';

import type { ILiveChannel, ILiveChannelsList } from '@/services/Channels';

import Utils from '@/utils';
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


// 組み込みプレイヤーと同様に、再生開始前に確保する再生バッファ (秒単位)
// Wholech は低遅延モードを利用しないため、通常モードと同じ 4 秒程度の遅延を許容する
const LIVE_PLAYBACK_BUFFER_SECONDS = 4.0;

// UI制御クラス
class UIController {
    wrap: HTMLElement;
    chList: HTMLElement;
    control: HTMLElement;
    volumeBtn: HTMLButtonElement;
    keepDisplaySw: HTMLInputElement;
    tableModeSw: HTMLInputElement;
    fullscreenBtn: HTMLButtonElement;
    highQualitySw: HTMLInputElement;
    hideTimer: ReturnType<typeof setTimeout> | null;
    delayHideTimer: ReturnType<typeof setTimeout> | null;
    onVolumeClick: () => void;
    onTuning: (ch: number | 'up' | 'down') => void;
    onHighQualityToggle: () => void;

    constructor(wrap: HTMLElement, chList: HTMLElement, control: HTMLElement, volumeBtn: HTMLButtonElement, keepDisplaySw: HTMLInputElement, tableModeSw: HTMLInputElement, fullscreenBtn: HTMLButtonElement, highQualitySw: HTMLInputElement) {
        this.wrap = wrap;
        this.chList = chList;
        this.control = control;
        this.volumeBtn = volumeBtn;
        this.keepDisplaySw = keepDisplaySw;
        this.tableModeSw = tableModeSw;
        this.fullscreenBtn = fullscreenBtn;
        this.highQualitySw = highQualitySw;
        this.hideTimer = null;
        this.delayHideTimer = null;
        this.onVolumeClick = () => {};
        this.onTuning = () => {};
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
        this.wrap.classList.toggle('keep-display', this.keepDisplaySw.checked);
        this.keepDisplaySw.addEventListener('change', () => {
            this.wrap.classList.toggle('keep-display', this.keepDisplaySw.checked);
            SaveWholechKeepDisplay(this.keepDisplaySw.checked);
        });

        // テーブルモードは保存済みの状態で開始し、切り替えるたびに保存する
        this.tableModeSw.checked = LoadWholechTableMode();
        ApplyWholechTableMode(this.tableModeSw.checked);
        this.tableModeSw.addEventListener('change', () => ApplyWholechTableMode(this.tableModeSw.checked));

        window.addEventListener('keydown', (e: KeyboardEvent) => this.handleKeydown(e, showAndHide));

        this.volumeBtn.addEventListener('click', () => this.onVolumeClick());
        this.highQualitySw.addEventListener('change', () => this.onHighQualityToggle());

        window.addEventListener('scroll', () => this.handleScroll());
    }

    handleKeydown(e: KeyboardEvent, showAndHide: () => void): void {
        const keyName = e.key;
        const activeElem = document.activeElement as HTMLElement;
        const activeChFrame = activeElem && activeElem.classList.contains('chframe');
        switch (keyName) {
            case 'V':
            case 'v':
                this.volumeBtn.click();
                this.volumeBtn.focus();
                break;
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

    setOnVolumeClick(callback: () => void): void {
        this.onVolumeClick = callback;
    }

    setOnTuning(callback: (ch: number | 'up' | 'down') => void): void {
        this.onTuning = callback;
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
    chFrames: ChannelFrame[];
    chList: HTMLElement;
    volumeBtn: HTMLButtonElement;
    highQualitySw: HTMLInputElement;
    onTuned: () => void;

    constructor(chFrames: ChannelFrame[], chList: HTMLElement, volumeBtn: HTMLButtonElement, highQualitySw: HTMLInputElement) {
        this.chFrames = chFrames;
        this.chList = chList;
        this.volumeBtn = volumeBtn;
        this.highQualitySw = highQualitySw;
        this.onTuned = () => {};
        this.highQualitySw.disabled = true;
    }

    tune(ch: number | 'up' | 'down' | 'all' | 'toggle-all' | ChannelFrame): void {
        const beforeMuted = this.chFrames.map(frame => frame.video.muted);
        const isSingleUnmuted = beforeMuted.filter(muted => !muted).length === 1;
        const unmutedIndex = beforeMuted.indexOf(false);
        let unmutePos: number | 'all' | null = null;
        if (typeof ch === 'number') {
            ch = ch === 0 ? 10 : ch;
            const foundFrameIndex = this.chFrames.findIndex(frame => frame.ch.remocon_id === ch);
            if (foundFrameIndex === -1) return;
            unmutePos = foundFrameIndex;
        } else if (ch === 'up' || ch === 'down') {
            if (isSingleUnmuted) {
                const relativeIndex = ch === 'up' ? 1 : -1;
                const index = (unmutedIndex + relativeIndex + this.chFrames.length) % this.chFrames.length;
                unmutePos = index;
            } else {
                const focusableFrameIndex = this.chFrames.findIndex(frame => frame.focusable);
                unmutePos = focusableFrameIndex;
            }
        } else if (ch === 'all') {
            unmutePos = 'all';
        } else if (ch === 'toggle-all') {
            const allMuted = this.chFrames.every(frame => frame.video.muted);
            if (allMuted) {
                unmutePos = 'all';
            }
        } else if (typeof ch === 'object') {
            const currentFrame = ch;
            const index = this.chFrames.indexOf(currentFrame);
            if (index === -1) return;
            if (!isSingleUnmuted || unmutedIndex !== index) {
                unmutePos = index;
            }
        }
        this.applyMuteState(unmutePos);
    }

    applyMuteState(unmutePos: number | 'all' | null): void {
        const previousUnmutedFrames = this.chFrames.filter(frame => frame.video.muted === false);
        const previousSingleUnmutedFrame = previousUnmutedFrames.length === 1 ? previousUnmutedFrames[0] : null;

        const newStates = Array(this.chFrames.length).fill(true);
        const isSingleUnmute = typeof unmutePos === 'number';
        if (isSingleUnmute) {
            newStates[unmutePos] = false;
        } else if (unmutePos === 'all') {
            newStates.fill(false);
        }
        this.chFrames.forEach((frame, index) => {
            frame.video.muted = newStates[index];
            frame.elem.classList.toggle('listening', newStates[index] === false);
        });

        const nextSingleUnmutedFrame = typeof unmutePos === 'number' ? this.chFrames[unmutePos] : null;
        if (previousSingleUnmutedFrame !== null &&
            previousSingleUnmutedFrame !== nextSingleUnmutedFrame) {
            previousSingleUnmutedFrame.reloadWithQuality('360p');
        }

        this.chList.classList.toggle('chosen', isSingleUnmute);
        this.highQualitySw.disabled = !isSingleUnmute;
        // 1チャンネルだけを選局している場合のみ保存し、全ch再生や選局解除では次回は未選局で開始する
        SaveWholechTunedChannel(isSingleUnmute ? this.chFrames[unmutePos].ch.id : null);
        if (isSingleUnmute) {
            this.chFrames.filter(frame => frame.focusable).forEach(frame => {
                frame.focusable = false;
            });
            this.chFrames[unmutePos].focusable = true;
            this.chFrames[unmutePos].elem.focus();
        }
        this.updateVolumeButton();
        this.onTuned();
    }

    updateVolumeButton(): void {
        const audible = this.chFrames.some(chFrame => !chFrame.video.muted);
        const allAudible = this.chFrames.every(chFrame => !chFrame.video.muted);
        // ボタン内のラベルを消さないよう、innerHTML ごと置き換えずにアイコンとラベルの文字だけを書き換える
        // ラベルにはツールチップと同じく、ボタンを押したときに起きる操作を表示する
        const icon = this.volumeBtn.querySelector<HTMLElement>('.material-icons')!;
        const label = this.volumeBtn.querySelector<HTMLElement>('.btn-label')!;
        if (audible) {
            icon.textContent = 'volume_up';
            if (allAudible) {
                label.textContent = 'ミュート';
                this.volumeBtn.title = 'ミュートする(V)';
            } else {
                label.textContent = '全ch聴く';
                this.volumeBtn.title = '全ch聴く(V)';
            }
        } else {
            icon.textContent = 'volume_off';
            label.textContent = '全ch聴く';
            this.volumeBtn.title = '全ch聴く(V)';
        }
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
    video: HTMLVideoElement;
    reloadButton: HTMLButtonElement;
    program: HTMLElement;
    title: HTMLElement;
    startTime: HTMLElement;
    endTime: HTMLElement;
    player: ReturnType<typeof mpegts.createPlayer> | null;
    currentQuality: '360p' | '810p';
    playbackStartup: AbortController | null;
    qualitySwitch: { quality: ChannelFrame['currentQuality']; controller: AbortController } | null;

    constructor(ch: ILiveChannel, tuner: Tuner) {
        this.ch = ch;
        this.tuner = tuner;
        this.elem = null as any;
        this.video = null as any;
        this.reloadButton = null as any;
        this.program = null as any;
        this.title = null as any;
        this.startTime = null as any;
        this.endTime = null as any;
        this.player = null;
        this.currentQuality = '360p';
        // 再読み込み時に、表示中の映像のバッファ待機を取り消す
        this.playbackStartup = null;
        // 画質切り替え中だけ、次の画質と準備を取り消すためのコントローラーを保持する
        this.qualitySwitch = null;
        this.createElement();
        this.setupEventListeners();
        this.initPlayer();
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
        <video playsinline controlsList="noremoteplayback" autoplay muted></video>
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
        <div class="control">
            <button type="button" class="reload btn" title="再読み込み" tabindex="-1"><i class="material-icons">refresh</i></button>
        </div>
        `;
        this.video = this.elem.querySelector('video')!;
        this.reloadButton = this.elem.querySelector('.reload')!;
        this.program = this.elem.querySelector('.program')!;
        this.title = this.elem.querySelector('.program-title')!;
        this.startTime = this.elem.querySelector('.program-start')!;
        this.endTime = this.elem.querySelector('.program-end')!;
    }

    setupEventListeners(): void {
        this.elem.addEventListener('click', () => this.tuner.tune(this));
        this.video.addEventListener('volumechange', (e: Event) => this.handleVolumeChange(e as Event & { target: HTMLVideoElement }));
    }

    handleVolumeChange(e: Event & { target: HTMLVideoElement }): void {
        // 切り替え直前に旧 video で発生したイベントは無視する
        if (e.target !== this.video) return;
        this.elem.classList.toggle('listening', !e.target.muted);
    }

    initPlayer(): void {
        if (mpegts.getFeatureList().mseLivePlayback) {
            const streamPath = `${Utils.api_base_url}/streams/live/${this.ch.display_channel_id}/360p/mpegts`;
            this.player = mpegts.createPlayer({
                type: 'mse',
                isLive: true,
                url: streamPath,
            });
            this.player.attachMediaElement(this.video);
            this.reloadButton.addEventListener('click', (e: Event) => this.handleReload(e as MouseEvent));
            this.playbackStartup = new AbortController();
            StartWholechPlayback(this.video, this.playbackStartup.signal, LIVE_PLAYBACK_BUFFER_SECONDS);
            this.player.load();
        }
    }

    reloadWithQuality(quality: '360p' | '810p'): void {
        const currentPlayer = this.player;
        if (currentPlayer === null || quality === this.qualitySwitch?.quality) return;

        // 準備中に画質が戻された場合は、準備中の配信だけを終了する
        this.qualitySwitch?.controller.abort();
        if (quality === this.currentQuality) return;

        const controller = new AbortController();
        this.qualitySwitch = { quality, controller };
        const streamPath = `${Utils.api_base_url}/streams/live/${this.ch.display_channel_id}/${quality}/mpegts`;
        SwitchWholechStream(this.video, streamPath, controller, LIVE_PLAYBACK_BUFFER_SECONDS, (video, player) => {
            this.playbackStartup?.abort();
            this.playbackStartup = null;
            this.qualitySwitch = null;
            this.video = video;
            this.player = player;
            this.currentQuality = quality;
            video.addEventListener('volumechange', (e: Event) => this.handleVolumeChange(e as Event & { target: HTMLVideoElement }));
            currentPlayer.destroy();
        }, () => {
            this.qualitySwitch = null;
        }, () => {
            this.tuner.onTuned();
        });
    }

    handleReload(e: MouseEvent): void {
        e.stopPropagation();
        // Shift キーで読み込みを停止する場合も含め、現在実行中の再生開始待機処理を無効化する
        this.qualitySwitch?.controller.abort();
        this.tuner.onTuned();
        this.playbackStartup?.abort();
        this.player?.unload();
        if (e.shiftKey) {
            alert('Shiftキーを押しながらクリックしたため、読み込み停止をしました。');
            return;
        }
        this.playbackStartup = new AbortController();
        StartWholechPlayback(this.video, this.playbackStartup.signal, LIVE_PLAYBACK_BUFFER_SECONDS);
        this.player?.load();
        void this.video.play().catch(() => {});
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
    volumeBtn: HTMLButtonElement;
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
        this.volumeBtn = document.getElementById('volumebutton') as HTMLButtonElement;
        this.keepDisplaySw = document.getElementById('keepshowsw') as HTMLInputElement;
        this.tableModeSw = document.getElementById('table-mode-sw') as HTMLInputElement;
        this.fullscreenBtn = document.getElementById('fsbutton') as HTMLButtonElement;
        this.highQualitySw = document.getElementById('high-quality-sw') as HTMLInputElement;

        this.uiController = new UIController(this.wrap, this.chList, this.control, this.volumeBtn, this.keepDisplaySw, this.tableModeSw, this.fullscreenBtn, this.highQualitySw);
        this.channelManager = new ChannelManager();
        this.chFrames = [];
        this.tuner = new Tuner(this.chFrames, this.chList, this.volumeBtn, this.highQualitySw);
        this.fullscreenController = new FullscreenController(this.fullscreenBtn);
    }

    applyHighQualityMode(): void {
        const unmutedFrames = this.chFrames.filter(frame => frame.video.muted === false);
        const singleUnmutedFrame = unmutedFrames.length === 1 ? unmutedFrames[0] : null;
        if (singleUnmutedFrame === null) return;
        const quality = this.highQualitySw.checked === true ? '810p' : '360p';
        singleUnmutedFrame.reloadWithQuality(quality);
    }

    async init(): Promise<void> {
        await this.channelManager.updateChannels();
        this.createChannelFrames();
        this.tuner.setOnTuned(() => {
            const frame = this.chFrames.find(frame => frame.video.muted === false);
            this.highQualitySw.checked = !this.highQualitySw.disabled &&
                (frame?.qualitySwitch?.quality ?? frame?.currentQuality) === '810p';
        });
        this.uiController.setOnVolumeClick(() => this.tuner.tune('toggle-all'));
        this.uiController.setOnTuning((ch) => this.tuner.tune(ch));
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
        ResumeWholechPlaybackOnGesture(() => this.chFrames.filter(frame => frame.video.muted === false).map(frame => frame.video));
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
