// 在畫面繪製前套用字級，避免先閃一次中字級（只用 localStorage，系統沒有個人帳號設定）
try {
  const s = localStorage.getItem('mw-type-scale');
  if (s === 'small' || s === 'large') document.documentElement.dataset.typeScale = s;
} catch (e) {
  console.warn('無法讀取字級偏好，使用中字級', e);
}
