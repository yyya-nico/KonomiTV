import mpegts from 'mpegts.js';

import Utils from '@/utils';


/** 再生可能になったら速度を 0 にし、指定したバッファを確保してから再生を進める。 */
export function StartWholechPlayback(
    video: HTMLVideoElement, signal: AbortSignal, bufferSeconds: number, onBuffered?: () => void,
): void {
    // Safari の MSE はバッファ量が揺らぎやすいため、組み込みプレイヤーと同じく 0.3 秒余裕を持たせる
    const targetBufferSeconds = bufferSeconds + (Utils.isSafari() ? 0.3 : 0);
    video.addEventListener('canplay', async () => {
        video.playbackRate = 0;

        // 再読み込みや選局で待機が取り消されるまで、現在位置より先のバッファ量を確認する
        while (signal.aborted === false) {
            const { buffered, currentTime } = video;
            if (buffered.length > 0 && buffered.end(buffered.length - 1) - currentTime >= targetBufferSeconds) break;
            await Utils.sleep(0.1);
        }

        // 待機中に破棄された映像の再生状態は変更しない
        if (signal.aborted) return;
        video.playbackRate = 1;
        onBuffered?.();
    }, { once: true, signal });
}

/** 別の video で次の配信を準備し、描画できる状態になったら入れ替える。 */
export function SwitchWholechStream(
    currentVideo: HTMLVideoElement,
    url: string,
    controller: AbortController,
    bufferSeconds: number,
    onSwitch: (video: HTMLVideoElement, player: mpegts.Player) => void,
    onCancel: () => void,
    onFailure: () => void,
): void {
    // 次の配信を別の video で再生し、切り替えが完了するまで旧映像と音声を維持する
    const nextVideo = currentVideo.cloneNode(false) as HTMLVideoElement;
    nextVideo.removeAttribute('src');
    nextVideo.muted = true;
    nextVideo.classList.add('pending-video');
    currentVideo.after(nextVideo);

    const nextPlayer = mpegts.createPlayer({ type: 'mse', isLive: true, url });
    const { signal } = controller;
    let frameCallbackId: number | undefined;

    // チューナーの空きがない場合や配信が止まった場合に、準備中の配信を残さない
    const failSwitch = (): void => {
        if (signal.aborted) return;
        controller.abort();
        onFailure();
    };
    const timeout = window.setTimeout(failSwitch, 30_000);
    const cleanup = (): void => {
        window.clearTimeout(timeout);
        nextPlayer.off(mpegts.Events.ERROR, failSwitch);
        nextVideo.removeEventListener('error', failSwitch);
        if (frameCallbackId !== undefined) nextVideo.cancelVideoFrameCallback(frameCallbackId);
    };
    const cancelSwitch = (): void => {
        cleanup();
        onCancel();
        nextPlayer.destroy();
        nextVideo.remove();
    };
    signal.addEventListener('abort', cancelSwitch, { once: true });

    const switchVideo = (): void => {
        if (signal.aborted) return;
        cleanup();
        signal.removeEventListener('abort', cancelSwitch);
        controller.abort();

        // 準備中に変更された音量とミュート状態を引き継ぎ、音声が二重にならないようにする
        const muted = currentVideo.muted;
        currentVideo.muted = true;
        nextVideo.volume = currentVideo.volume;
        nextVideo.muted = muted;
        nextVideo.classList.remove('pending-video');
        currentVideo.remove();
        onSwitch(nextVideo, nextPlayer);
    };

    nextPlayer.on(mpegts.Events.ERROR, failSwitch);
    nextVideo.addEventListener('error', failSwitch, { signal });
    StartWholechPlayback(nextVideo, signal, bufferSeconds, () => {
        // バッファ確保に加えて、描画に渡されるフレームを確認してから旧配信を終了する
        if (typeof nextVideo.requestVideoFrameCallback === 'function') {
            frameCallbackId = nextVideo.requestVideoFrameCallback(switchVideo);
        } else {
            // フレーム通知に非対応の環境では、再生位置が実際に進んだことを確認する
            const bufferedTime = nextVideo.currentTime;
            const onTimeUpdate = (): void => {
                if (nextVideo.paused || nextVideo.seeking || nextVideo.currentTime <= bufferedTime) return;
                nextVideo.removeEventListener('timeupdate', onTimeUpdate);
                switchVideo();
            };
            nextVideo.addEventListener('timeupdate', onTimeUpdate, { signal });
        }
    });
    try {
        nextPlayer.attachMediaElement(nextVideo);
        nextPlayer.load();
        void nextVideo.play().catch(failSwitch);
    } catch {
        failSwitch();
    }
}
