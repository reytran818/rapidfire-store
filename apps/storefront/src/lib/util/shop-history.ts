// Pass only our marker. Copying Next's internal state would bypass its URL update.
export const shopHistoryState = (win: Window) =>
  win.history.state?.rfShopBack ? { rfShopBack: true } : null
