// 全チャンネル枠を方向キーの候補に含めるため、Tab 移動用の tabindex が -1 の枠も取得する
const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, [tabindex], .chframe';

export function MoveWholechFocus(
    event: KeyboardEvent,
    key: 'ArrowUp' | 'ArrowRight' | 'ArrowDown' | 'ArrowLeft',
    channelList: HTMLElement,
): void {
    const focusable = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(element =>
        (element.tabIndex >= 0 || element.matches('.chframe')) &&
        !element.matches(':disabled, input[type="hidden"]') &&
        !element.closest('[inert]') &&
        element.getClientRects().length > 0 &&
        getComputedStyle(element).visibility === 'visible',
    );
    const tabStop = channelList.querySelector<HTMLElement>('.chframe[tabindex="0"]');
    const active = document.activeElement;
    const origin = active instanceof HTMLElement && focusable.includes(active) ? active : null;
    let next: HTMLElement | undefined;

    // フォーカスがなければ、従来通り Tab 移動の起点となっているチャンネル枠を優先する
    if (origin === null) {
        next = focusable.find(element => element === tabStop) ?? focusable[0];
    } else {
        const originRect = origin.getBoundingClientRect();
        const originX = originRect.left + originRect.width / 2;
        const originY = originRect.top + originRect.height / 2;
        const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
        const sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
        let bestScore = Infinity;

        // 各要素の中心を比較し、指定方向にあり、移動軸からのずれが小さい要素を優先する
        for (const element of focusable) {
            const rect = element.getBoundingClientRect();
            const dx = rect.left + rect.width / 2 - originX;
            const dy = rect.top + rect.height / 2 - originY;
            const primary = (horizontal ? dx : dy) * sign;
            const secondary = Math.abs(horizontal ? dy : dx);
            const score = primary + secondary * 2;
            if (primary > 1 && score < bestScore) {
                next = element;
                bestScore = score;
            }
        }
    }

    // 移動先があるときだけ、矢印キーによるブラウザー標準のスクロールを抑止する
    if (next === undefined) return;
    event.preventDefault();

    // チャンネル枠に移った場合は Tab 移動や選局に使う起点も更新する
    if (next.matches('.chframe') && next !== tabStop) {
        if (tabStop !== null) tabStop.tabIndex = -1;
        next.tabIndex = 0;
    }
    next.focus();
}
