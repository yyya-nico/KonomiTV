<template>
    <!-- ベース画面の中にそれぞれの設定画面で異なる部分を記述する -->
    <SettingsBase>
        <h2 class="settings__heading">
            <a v-ripple class="settings__back-button" @click="$router.back()">
                <Icon icon="fluent:chevron-left-12-filled" width="27px" />
            </a>
            <svg width="27px" height="27px" viewBox="0 0 512 512">
                <path fill="currentColor" d="M248.039 381.326L355.039 67.8258C367.539 28.3257 395.039 34.3258 406.539 34.3258C431.039 34.3258 453.376 61.3258 441.039 96.8258C362.639 322.426 343.539 375.326 340.539 384.826C338.486 391.326 342.039 391.326 345.539 391.326C377.039 391.326 386.539 418.326 386.539 435.326C386.539 458.826 371.539 477.326 350.039 477.326H214.539C179.039 477.326 85.8269 431.3 88.0387 335.826C91.0387 206.326 192.039 183.326 243.539 183.326H296.539L265.539 272.326H243.539C185.539 272.326 174.113 314.826 176.039 334.326C180.039 374.826 215.039 389.814 237.039 390.326C244.539 390.5 246.039 386.826 248.039 381.326Z" />
            </svg>
            <span class="ml-2">データ放送</span>
        </h2>
        <div class="settings__content">
            <div class="settings__item settings__item--switch settings__item--sync-disabled">
                <label class="settings__item-heading" for="tv_show_data_broadcasting">テレビをみるときにデータ放送機能を利用する</label>
                <label class="settings__item-label" for="tv_show_data_broadcasting">
                    データ放送画面自体のオン/オフは、視聴画面右側のパネルからリモコンを表示した上で、リモコンの d ボタンから切り替えられます。<br>
                </label>
                <label class="settings__item-label" for="tv_show_data_broadcasting">
                    データ放送機能をオンにすると、視聴時の負荷が若干高くなります。データ放送を利用しない場合や、スペックの低い Android デバイスで動作が重い場合は、オフに設定してみてください。<br>
                </label>
                <v-switch class="settings__item-switch" color="primary" id="tv_show_data_broadcasting" hide-details
                    v-model="settingsStore.settings.tv_show_data_broadcasting">
                </v-switch>
            </div>
            <div class="settings__item settings__item--switch settings__item--sync-disabled">
                <label class="settings__item-heading" for="enable_internet_access_from_data_broadcasting">データ放送からのインターネットアクセスを有効にする</label>
                <label class="settings__item-label" for="enable_internet_access_from_data_broadcasting">
                    オンにすると、データ放送機能を利用する際に、データ放送からインターネットにアクセスできるようになります。<br>
                    たとえば紅白歌合戦の視聴者投票をはじめとした双方向番組に参加したり、ネット接続時限定のミニゲームが遊べるようになります。<br>
                </label>
                <label class="settings__item-label" for="enable_internet_access_from_data_broadcasting">
                    その一方で、<b>データ放送からのインターネットアクセスが有効な場合、あなたの視聴データがテレビ局に送信されることがあります。</b><br>
                    大半のチャンネルでは個別に視聴データの送信を無効化できますが、依然プライバシー上の問題が残ります。
                    通常はオフにしておき、双方向コンテンツを使うときだけオンにすることをおすすめします。<br>
                </label>
                <v-switch class="settings__item-switch" color="primary" id="enable_internet_access_from_data_broadcasting" hide-details
                    v-model="settingsStore.settings.enable_internet_access_from_data_broadcasting">
                </v-switch>
            </div>
            <v-divider class="mt-6"></v-divider>
            <div class="settings__item settings__item--sync-disabled" @submit.prevent>
                <label class="settings__item-heading">お住まいの郵便番号</label>
                <label class="settings__item-label">
                    ここで設定した郵便番号をもとに、データ放送の地域情報（ニュース・天気予報など）が表示されます。<br>
                    設定しない場合、データ放送の一部のコンテンツが利用できないことがあります。<br>
                </label>
                <v-text-field class="settings__item-form" color="primary" variant="outlined"
                    placeholder="郵便番号" :density="is_form_dense ? 'compact' : 'default'"
                    :rules="[data_broadcasting_zip_code_validation]" v-model="data_broadcasting_zip_code"
                    @blur="formatZipCodeOnBlur">
                </v-text-field>
            </div>
            <div class="settings__item settings__item--sync-disabled mt-2">
                <label class="settings__item-heading">お住まいの都道府県</label>
                <label class="settings__item-label">
                    ここで設定した都道府県をもとに、データ放送の地域情報（ニュース・天気予報など）が表示されます。<br>
                    設定しない場合、データ放送の一部のコンテンツが利用できないことがあります。<br>
                </label>
                <v-select class="settings__item-form" color="primary" variant="outlined" hide-details
                    :density="is_form_dense ? 'compact' : 'default'"
                    :items="data_broadcasting_prefectures" v-model="data_broadcasting_prefecture">
                </v-select>
            </div>
            <div class="settings__item">
                <div class="settings__item-heading text-error-lighten-1">データ放送の保存データをリセット</div>
                <div class="settings__item-label">
                    このデバイス（ブラウザ）に保存されているデータ放送の保存データを、初期状態にリセット (消去) できます。<br>
                    保存データには、データ放送内のミニゲームの得点、プレゼント企画のスタンプ個数、設定などが含まれます。<br>
                    <strong class="text-error-lighten-1">保存データをリセットすると、元に戻すことはできません。十分ご注意ください。</strong><br>
                </div>
            </div>
            <v-btn class="settings__save-button bg-error mt-5" variant="flat" @click="resetNVRAMSettings()">
                <Icon icon="material-symbols:device-reset-rounded" class="mr-2" height="23px" />保存データをリセット
            </v-btn>
        </div>
    </SettingsBase>
</template>
<script lang="ts">

import { mapStores } from 'pinia';
import { defineComponent } from 'vue';

import Message from '@/message';
import useServerSettingsStore from '@/stores/ServerSettingsStore';
import useSettingsStore from '@/stores/SettingsStore';
import Utils, { DATA_BROADCASTING_PREFECTURE_UNSET, DATA_BROADCASTING_PREFECTURES, DataBroadcastingUtils } from '@/utils';
import SettingsBase from '@/views/Settings/Base.vue';

export default defineComponent({
    name: 'Settings-DataBroadcasting',
    components: {
        SettingsBase,
    },
    data() {
        return {

            // フォームを小さくするかどうか
            is_form_dense: Utils.isSmartphoneHorizontal(),

            // データ放送向け郵便番号設定
            data_broadcasting_zip_code: '' as string,

            // データ放送向け郵便番号（日本）のバリデーション関数
            data_broadcasting_zip_code_validation: (value: string) => {
                if (value === '') {
                    return true;
                }
                if (value.match(/^[0-9]{3}-?[0-9]{4}$/) === null) {
                    return '郵便番号を正しく入力してください。';
                }
                return true;
            },

            // データ放送向け都道府県設定
            data_broadcasting_prefecture: DATA_BROADCASTING_PREFECTURE_UNSET as string,
            data_broadcasting_prefectures: DATA_BROADCASTING_PREFECTURES.map((item) => ({title: item.title, value: item.value})),
        };
    },
    computed: {
        ...mapStores(useServerSettingsStore, useSettingsStore),
    },
    watch: {
        async data_broadcasting_zip_code(new_value: string) {
            // バリデーションチェック
            // なぜか Vuetify のバリデーション機能を使うと一つ前の入力値のバリデーション結果が返ってきてしまう (?) ので、自前でチェックする
            if (this.data_broadcasting_zip_code_validation(new_value) !== true) {
                return;
            }
            // 郵便番号設定を LocalStorage に保存する
            DataBroadcastingUtils.setZipCode(new_value);
        },
        data_broadcasting_prefecture(new_value: string) {
            // 都道府県設定を LocalStorage に保存する
            DataBroadcastingUtils.setPrefecture(new_value);
        }
    },
    async created() {
        // config.yaml で郵便番号/都道府県のデフォルト値が設定されていれば、未設定の場合のみこのデバイスに反映する
        DataBroadcastingUtils.applyServerDefaultsIfNeeded(await this.serverSettingsStore.fetchServerSettingsOnce());
        // 郵便番号/都道府県設定を LocalStorage から読み込む
        this.data_broadcasting_zip_code = DataBroadcastingUtils.getZipCode();
        this.data_broadcasting_prefecture = DataBroadcastingUtils.getPrefecture();
    },
    methods: {
        formatZipCodeOnBlur() {
            // ハイフンなしの7桁数字入力時は自動でハイフンを付与する
            if (this.data_broadcasting_zip_code.match(/^[0-9]{7}$/) !== null) {
                this.data_broadcasting_zip_code = `${this.data_broadcasting_zip_code.slice(0, 3)}-${this.data_broadcasting_zip_code.slice(3)}`;
            }
        },
        async resetNVRAMSettings() {
            // データ放送の保存データをすべて削除する
            DataBroadcastingUtils.resetNVRAM();
            // config.yaml で郵便番号/都道府県のデフォルト値が設定されていれば、初期状態としてそれを反映する
            DataBroadcastingUtils.applyServerDefaultsIfNeeded(await this.serverSettingsStore.fetchServerSettingsOnce());
            this.data_broadcasting_zip_code = DataBroadcastingUtils.getZipCode();
            this.data_broadcasting_prefecture = DataBroadcastingUtils.getPrefecture();
            Message.success('データ放送の保存データをリセットしました。');
        }
    }
});

</script>