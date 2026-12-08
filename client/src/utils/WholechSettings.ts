/**
 * まるごとch (通常版・軽量版・簡易版) で、ブラウザーに保存して次回も引き継ぐ表示状態を管理する
 * - テーブルモード: スマホを机に置いた状態でも番組名を読めるよう、番組名を大きく表示するモード (3画面共通)
 * - 表示固定: 番組情報を自動で隠さずに表示し続けるかどうか (3画面共通)
 * - 選局: 音声を聴いているチャンネル (個別に選局できる通常版・軽量版で共通。全ch再生の状態は保存しない)
 */

// 3画面で共通の保存先キー
const WHOLECH_TABLE_MODE_STORAGE_KEY = 'KonomiTV-Wholech-TableMode';
const WHOLECH_KEEP_DISPLAY_STORAGE_KEY = 'KonomiTV-Wholech-KeepDisplay';
// 通常版・軽量版で共通の保存先キー
const WHOLECH_TUNED_CHANNEL_STORAGE_KEY = 'KonomiTV-Wholech-TunedChannel';


/**
 * localStorage から値を読み込む
 * @param key 保存先キー
 * @returns 保存されている値 (未保存の場合や localStorage が使えない環境では null)
 */
function LoadItem(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        // プライベートブラウジングなどで localStorage が使えない環境では、未保存として扱う
        return null;
    }
}


/**
 * localStorage に値を保存する
 * @param key 保存先キー
 * @param value 保存する値 (null の場合は保存済みの値を削除する)
 */
function SaveItem(key: string, value: string | null): void {
    try {
        if (value === null) {
            localStorage.removeItem(key);
        } else {
            localStorage.setItem(key, value);
        }
    } catch {
        // 保存できない環境でも、画面上の切り替え自体は行えるので無視する
    }
}


/**
 * 保存されているテーブルモードの状態を読み込む
 * @returns テーブルモードが有効なら true (未保存の場合は無効扱い)
 */
export function LoadWholechTableMode(): boolean {
    return LoadItem(WHOLECH_TABLE_MODE_STORAGE_KEY) === 'true';
}


/**
 * テーブルモードの状態を画面に反映し、localStorage に保存する
 * 見た目の変更は <body> の table-mode クラスを起点に、各画面の SCSS 側で定義している
 * @param enabled テーブルモードを有効にするなら true
 */
export function ApplyWholechTableMode(enabled: boolean): void {
    document.body.classList.toggle('table-mode', enabled);
    SaveItem(WHOLECH_TABLE_MODE_STORAGE_KEY, String(enabled));
}


/**
 * 保存されている表示固定の状態を読み込む
 * @returns 表示固定が有効なら true (未保存の場合は、各画面の初期状態と同じく有効扱い)
 */
export function LoadWholechKeepDisplay(): boolean {
    return LoadItem(WHOLECH_KEEP_DISPLAY_STORAGE_KEY) !== 'false';
}


/**
 * 表示固定の状態を localStorage に保存する
 * @param enabled 表示固定を有効にするなら true
 */
export function SaveWholechKeepDisplay(enabled: boolean): void {
    SaveItem(WHOLECH_KEEP_DISPLAY_STORAGE_KEY, String(enabled));
}


/**
 * 保存されている選局中のチャンネルを読み込む
 * @returns 選局中だったチャンネルの ID (選局していなかった場合は null)
 */
export function LoadWholechTunedChannel(): string | null {
    return LoadItem(WHOLECH_TUNED_CHANNEL_STORAGE_KEY);
}


/**
 * 選局中のチャンネルを localStorage に保存する
 * 全ch再生や選局解除の状態は保存せず、次回は未選局の状態で開始する
 * @param channelId 選局中のチャンネルの ID (1チャンネルだけを選局していない場合は null)
 */
export function SaveWholechTunedChannel(channelId: string | null): void {
    SaveItem(WHOLECH_TUNED_CHANNEL_STORAGE_KEY, channelId);
}


/**
 * ページを開いた直後に選局を復元した場合、ブラウザーの自動再生制限で音声付きの再生が止められることがあるため、
 * 最初のユーザー操作で止まっている映像の再生を始める
 * 再生を始めるための操作で選局解除などが起きないよう、その操作による選局やキー操作は画面に伝えずに打ち切る
 * @param getVideos 再生を始めるべき (音声を聴いている) video 要素を返す関数
 */
export function ResumeWholechPlaybackOnGesture(getVideos: () => HTMLVideoElement[]): void {
    const controller = new AbortController();
    let resumedByPointer = false;
    const resume = (event: Event): void => {
        // ポインター操作で再生を始めた場合は、続いて発生する click (チャンネル枠の選局操作) を打ち切って監視を終える
        if (event.type === 'click') {
            if (resumedByPointer) {
                event.stopPropagation();
                event.preventDefault();
            }
            controller.abort();
            return;
        }

        // 自動再生が許可されていた場合など、止まっている映像がなければ何もせずに監視を終える
        const pausedVideos = getVideos().filter(video => video.paused);
        if (pausedVideos.length === 0) {
            controller.abort();
            return;
        }
        pausedVideos.forEach(video => void video.play().catch(() => {}));

        // キー操作で再生を始めた場合は、そのキーによる選局などを打ち切る
        // ポインター操作では操作部の表示などを通常通り行うため、pointerdown 自体は打ち切らない
        if (event.type === 'keydown') {
            event.stopPropagation();
            event.preventDefault();
            controller.abort();
        } else {
            resumedByPointer = true;
        }
    };
    // 各画面の操作より先に処理できるよう、キャプチャフェーズで監視する
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('pointerdown', resume, options);
    window.addEventListener('keydown', resume, options);
    window.addEventListener('click', resume, options);
    // スクロールなどで click が発生しなかった場合は、後の無関係なクリックを打ち切らないよう監視を終える
    window.addEventListener('pointercancel', () => controller.abort(), options);
}
