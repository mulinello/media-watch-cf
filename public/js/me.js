// 登入者與權限。後端每個端點都會再檢查一次，這裡只決定畫面上要不要出現按鈕。
// 編制：系統管理員（群組）> 總經理 > 副總經理（公傳、企整，只看本部門）> 業務（只看自己）
export const me = { user: '', name: '', role: 'sales', dept: null };
const RANK = { sales: 1, vp: 2, gm: 3, admin: 4 };
export const can = (need) => (RANK[me.role] || 0) >= RANK[need];
export const ROLE_LABEL = { admin: '系統管理員', gm: '總經理', vp: '副總經理', sales: '業務' };
export const ROLE_HINT = {
  admin: '全部權限：帳號、掃描、重判、客戶名單；唯一能看每個人逐筆操作紀錄（行為＋時間）',
  gm: '看得到全部業務的客戶、提案、筆記與使用統計；可指派客戶給任何業務；可新增與調整業務帳號',
  vp: '看得到本部門業務的客戶、提案、筆記與使用統計；可指派客戶給本部門業務；可新增與調整本部門業務帳號',
  sales: '只看得到指派給自己的客戶，以及自己的提案、筆記；競媒資料全部可查',
};
