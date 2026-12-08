
import type { IServerSettings } from '@/services/Settings';


/**
 * データ放送の NVRAM に書き込む都道府県の名前
 * サーバー側の app.config.DataBroadcastingPrefecture と一致させる必要がある
 */
export type DataBroadcastingPrefecture =
    '西北海道' | '東北海道' |
    '青森県' | '岩手県' | '宮城県' | '秋田県' | '山形県' | '福島県' |
    '茨城県' | '栃木県' | '群馬県' | '埼玉県' | '千葉県' | '東京都' | '東京都島部' | '神奈川県' |
    '新潟県' | '富山県' | '石川県' | '福井県' | '山梨県' | '長野県' |
    '岐阜県' | '静岡県' | '愛知県' | '三重県' |
    '滋賀県' | '京都府' | '大阪府' | '兵庫県' | '奈良県' | '和歌山県' |
    '鳥取県' | '島根県' | '岡山県' | '広島県' | '山口県' |
    '徳島県' | '香川県' | '愛媛県' | '高知県' |
    '福岡県' | '佐賀県' | '長崎県' | '熊本県' | '大分県' | '宮崎県' | '鹿児島県' | '鹿児島県島部' | '沖縄県';

/**
 * データ放送の都道府県設定の選択肢
 * name: config.yaml で指定する都道府県名 (未設定の場合は null)
 * title: 設定画面に表示する名前
 * value: (都道府県番号)-0b(地域符号の2進数表現) の形式の値
 */
export const DATA_BROADCASTING_PREFECTURES: {name: DataBroadcastingPrefecture | null; title: string; value: string}[] = [
    {name: null, title: '未設定', value: '255-0b0'},
    {name: '西北海道', title: '西北海道', value: '2-0b000101101011'},
    {name: '東北海道', title: '東北海道', value: '1-0b000101101011'},
    {name: '青森県', title: '青森県', value: '3-0b010001100111'},
    {name: '岩手県', title: '岩手県', value: '4-0b010111010100'},
    {name: '宮城県', title: '宮城県', value: '5-0b011101011000'},
    {name: '秋田県', title: '秋田県', value: '6-0b101011000110'},
    {name: '山形県', title: '山形県', value: '7-0b111001001100'},
    {name: '福島県', title: '福島県', value: '8-0b000110101110'},
    {name: '茨城県', title: '茨城県', value: '9-0b110001101001'},
    {name: '栃木県', title: '栃木県', value: '10-0b111000111000'},
    {name: '群馬県', title: '群馬県', value: '11-0b100110001011'},
    {name: '埼玉県', title: '埼玉県', value: '12-0b011001001011'},
    {name: '千葉県', title: '千葉県', value: '13-0b000111000111'},
    {name: '東京都', title: '東京都 (島部を除く)', value: '14-0b101010101100'},
    {name: '東京都島部', title: '東京都島部 (伊豆・小笠原諸島)', value: '49-0b101010101100'},
    {name: '神奈川県', title: '神奈川県', value: '15-0b010101101100'},
    {name: '新潟県', title: '新潟県', value: '16-0b010011001110'},
    {name: '富山県', title: '富山県', value: '17-0b010100111001'},
    {name: '石川県', title: '石川県', value: '18-0b011010100110'},
    {name: '福井県', title: '福井県', value: '19-0b100100101101'},
    {name: '山梨県', title: '山梨県', value: '20-0b110101001010'},
    {name: '長野県', title: '長野県', value: '21-0b100111010010'},
    {name: '岐阜県', title: '岐阜県', value: '22-0b101001100101'},
    {name: '静岡県', title: '静岡県', value: '23-0b101001011010'},
    {name: '愛知県', title: '愛知県', value: '24-0b100101100110'},
    {name: '三重県', title: '三重県', value: '25-0b001011011100'},
    {name: '滋賀県', title: '滋賀県', value: '26-0b110011100100'},
    {name: '京都府', title: '京都府', value: '27-0b010110011010'},
    {name: '大阪府', title: '大阪府', value: '28-0b110010110010'},
    {name: '兵庫県', title: '兵庫県', value: '29-0b011001110100'},
    {name: '奈良県', title: '奈良県', value: '30-0b101010010011'},
    {name: '和歌山県', title: '和歌山県', value: '31-0b001110010110'},
    {name: '鳥取県', title: '鳥取県', value: '32-0b110100100011'},
    {name: '島根県', title: '島根県', value: '33-0b001100011011'},
    {name: '岡山県', title: '岡山県', value: '34-0b001010110101'},
    {name: '広島県', title: '広島県', value: '35-0b101100110001'},
    {name: '山口県', title: '山口県', value: '36-0b101110011000'},
    {name: '徳島県', title: '徳島県', value: '37-0b111001100010'},
    {name: '香川県', title: '香川県', value: '38-0b100110110100'},
    {name: '愛媛県', title: '愛媛県', value: '39-0b000110011101'},
    {name: '高知県', title: '高知県', value: '40-0b001011100011'},
    {name: '福岡県', title: '福岡県', value: '41-0b011000101101'},
    {name: '佐賀県', title: '佐賀県', value: '42-0b100101011001'},
    {name: '長崎県', title: '長崎県', value: '43-0b101000101011'},
    {name: '熊本県', title: '熊本県', value: '44-0b100010100111'},
    {name: '大分県', title: '大分県', value: '45-0b110010001101'},
    {name: '宮崎県', title: '宮崎県', value: '46-0b110100011100'},
    {name: '鹿児島県', title: '鹿児島県 (南西諸島を除く)', value: '47-0b110101000101'},
    {name: '鹿児島県島部', title: '鹿児島県島部 (南西諸島の鹿児島県域)', value: '50-0b110101000101'},
    {name: '沖縄県', title: '沖縄県', value: '48-0b001101110010'},
];

// 都道府県が未設定であることを表す値
export const DATA_BROADCASTING_PREFECTURE_UNSET = '255-0b0';

// データ放送の NVRAM のうち、郵便番号/都道府県設定の保存に使う LocalStorage キーのプレフィックス
// LiveDataBroadcastingManager で BMLBrowser に渡している storagePrefix + nvramPrefix に receiverinfo/ (URL エンコード済み) を付けたもの
const NVRAM_LOCAL_STORAGE_PREFIX = 'KonomiTV-BMLBrowser_nvram_prefix=receiverinfo%2F';

// config.yaml で設定されたデフォルト値を、このデバイスにすでに反映したかどうかを記録する LocalStorage キー
// 一度反映したあとはユーザーが「未設定」に戻しても再度上書きしないよう、郵便番号と都道府県それぞれで記録する
const DEFAULT_ZIP_CODE_APPLIED_KEY = 'KonomiTV-DataBroadcasting-DefaultZipCodeApplied';
const DEFAULT_PREFECTURE_APPLIED_KEY = 'KonomiTV-DataBroadcasting-DefaultPrefectureApplied';


/**
 * データ放送関連のユーティリティ
 * 郵便番号/都道府県設定はデバイス間で同期せず、データ放送の NVRAM (LocalStorage) にデバイスごとに保存している
 */
export class DataBroadcastingUtils {

    /**
     * NVRAM に保存されている郵便番号を 123-4567 形式で取得する
     * @returns 郵便番号 (未設定または読み込めなかった場合は空文字)
     */
    static getZipCode(): string {
        const zip_code_raw = localStorage.getItem(`${NVRAM_LOCAL_STORAGE_PREFIX}zipcode`);
        if (zip_code_raw === null) {
            return '';
        }
        try {
            // 3文字目と4文字目の間に - を挿入する
            const zip_code = window.atob(zip_code_raw);
            return zip_code.slice(0, 3) + '-' + zip_code.slice(3);
        } catch (error) {
            return '';
        }
    }


    /**
     * 郵便番号を NVRAM に保存する
     * @param zip_code 123-4567 または 1234567 形式の郵便番号 (空文字の場合は削除する)
     */
    static setZipCode(zip_code: string): void {
        if (zip_code !== '') {
            // - を除去してから Base64 エンコードする
            const zip_code_raw = window.btoa(zip_code.replace('-', ''));
            localStorage.setItem(`${NVRAM_LOCAL_STORAGE_PREFIX}zipcode`, zip_code_raw);
        } else {
            // 未設定の場合は LocalStorage から削除する
            localStorage.removeItem(`${NVRAM_LOCAL_STORAGE_PREFIX}zipcode`);
        }
    }


    /**
     * NVRAM に保存されている都道府県を、DATA_BROADCASTING_PREFECTURES の value 形式で取得する
     * 現在設定されている都道府県を特定するだけなら regioncode は不要なので、省略している
     * @returns 都道府県の value (未設定または読み込めなかった場合は DATA_BROADCASTING_PREFECTURE_UNSET)
     */
    static getPrefecture(): string {
        const prefecture_raw = localStorage.getItem(`${NVRAM_LOCAL_STORAGE_PREFIX}prefecture`);
        if (prefecture_raw === null) {
            return DATA_BROADCASTING_PREFECTURE_UNSET;
        }
        try {
            const prefecture = window.atob(prefecture_raw).charCodeAt(0);
            const item = DATA_BROADCASTING_PREFECTURES.find((item) => item.value.startsWith(`${prefecture}-`));
            return item?.value ?? DATA_BROADCASTING_PREFECTURE_UNSET;
        } catch (error) {
            return DATA_BROADCASTING_PREFECTURE_UNSET;
        }
    }


    /**
     * 都道府県 (と地域符号) を NVRAM に保存する
     * @param value DATA_BROADCASTING_PREFECTURES の value 形式の値 (DATA_BROADCASTING_PREFECTURE_UNSET の場合は削除する)
     */
    static setPrefecture(value: string): void {
        if (value !== DATA_BROADCASTING_PREFECTURE_UNSET) {
            const values = value.split('-0b');
            const prefecture_number = parseInt(values[0]);
            const prefecture_raw = window.btoa(String.fromCharCode(prefecture_number));
            localStorage.setItem(`${NVRAM_LOCAL_STORAGE_PREFIX}prefecture`, prefecture_raw);
            const region_code_number = parseInt(values[1], 2);  // 2進数の文字列を10進数の数値に変換する
            const region_code_raw = window.btoa(String.fromCharCode(region_code_number >> 8, region_code_number & 0xff));
            localStorage.setItem(`${NVRAM_LOCAL_STORAGE_PREFIX}regioncode`, region_code_raw);
        } else {
            // 未設定の場合は LocalStorage から削除する
            localStorage.removeItem(`${NVRAM_LOCAL_STORAGE_PREFIX}prefecture`);
            localStorage.removeItem(`${NVRAM_LOCAL_STORAGE_PREFIX}regioncode`);
        }
    }


    /**
     * config.yaml で設定された郵便番号/都道府県のデフォルト値を、まだ設定されていないこのデバイスの NVRAM に反映する
     * すでにこのデバイスで設定済みの値は上書きしない
     * また一度デフォルト値を反映したあとは、ユーザーが未設定に戻した場合でも再度反映しない
     * @param server_settings サーバー設定 (取得できなかった場合は null)
     */
    static applyServerDefaultsIfNeeded(server_settings: IServerSettings | null): void {
        if (server_settings === null) {
            return;
        }

        // 郵便番号のデフォルト値が設定されていて、このデバイスでまだ郵便番号が未設定かつ未反映の場合のみ反映する
        const default_zip_code = server_settings.tv.data_broadcasting_default_zip_code;
        if (default_zip_code !== null && localStorage.getItem(DEFAULT_ZIP_CODE_APPLIED_KEY) === null) {
            if (DataBroadcastingUtils.getZipCode() === '') {
                DataBroadcastingUtils.setZipCode(default_zip_code);
            }
            localStorage.setItem(DEFAULT_ZIP_CODE_APPLIED_KEY, 'true');
        }

        // 都道府県のデフォルト値が設定されていて、このデバイスでまだ都道府県が未設定かつ未反映の場合のみ反映する
        const default_prefecture = server_settings.tv.data_broadcasting_default_prefecture;
        if (default_prefecture !== null && localStorage.getItem(DEFAULT_PREFECTURE_APPLIED_KEY) === null) {
            const item = DATA_BROADCASTING_PREFECTURES.find((item) => item.name === default_prefecture);
            if (item !== undefined && DataBroadcastingUtils.getPrefecture() === DATA_BROADCASTING_PREFECTURE_UNSET) {
                DataBroadcastingUtils.setPrefecture(item.value);
            }
            localStorage.setItem(DEFAULT_PREFECTURE_APPLIED_KEY, 'true');
        }
    }


    /**
     * データ放送の保存データ (NVRAM) をすべてリセットする
     * config.yaml のデフォルト値の反映状態もリセットし、次回 applyServerDefaultsIfNeeded() 実行時に再度反映されるようにする
     */
    static resetNVRAM(): void {
        // KonomiTV-BMLBrowser_nvram_ から始まる LocalStorage の項目をすべて削除する
        for (const key in localStorage) {
            if (key.startsWith('KonomiTV-BMLBrowser_nvram_')) {
                localStorage.removeItem(key);
            }
        }
        localStorage.removeItem(DEFAULT_ZIP_CODE_APPLIED_KEY);
        localStorage.removeItem(DEFAULT_PREFECTURE_APPLIED_KEY);
    }
}
