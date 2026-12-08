/**
 * まるごとch (通常版・軽量版・簡易版) で共通の「テーブルモード」の状態を管理する
 * テーブルモードは、スマホを机に置いた状態でも番組名を読めるよう、番組名を大きく表示するモード
 * 机に置いて見るときに毎回使うことを想定し、3画面で共通のキーで localStorage に保存して次回も引き継ぐ
 */

// 3画面で共通の保存先キー
const WHOLECH_TABLE_MODE_STORAGE_KEY = 'KonomiTV-Wholech-TableMode';


/**
 * 保存されているテーブルモードの状態を読み込む
 * @returns テーブルモードが有効なら true (未保存の場合は無効扱い)
 */
export function LoadWholechTableMode(): boolean {
    try {
        return localStorage.getItem(WHOLECH_TABLE_MODE_STORAGE_KEY) === 'true';
    } catch {
        // プライベートブラウジングなどで localStorage が使えない環境では、無効として扱う
        return false;
    }
}


/**
 * テーブルモードの状態を画面に反映し、localStorage に保存する
 * 見た目の変更は <body> の table-mode クラスを起点に、各画面の SCSS 側で定義している
 * @param enabled テーブルモードを有効にするなら true
 */
export function ApplyWholechTableMode(enabled: boolean): void {
    document.body.classList.toggle('table-mode', enabled);
    try {
        localStorage.setItem(WHOLECH_TABLE_MODE_STORAGE_KEY, String(enabled));
    } catch {
        // 保存できない環境でも、表示の切り替え自体は行えるので無視する
    }
}
