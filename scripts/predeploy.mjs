// 上線防護：部署前必過 lint 與單元測試。scripts/deploy.mjs 在動到 D1 之前先跑這支，失敗就整個停止。
// 沒有略過檢查的開關，緊急修正也要先讓測試通過。可單獨執行：node scripts/predeploy.mjs
import { execFileSync } from 'node:child_process';

for (const [label, script] of [['lint', 'lint'], ['單元測試', 'test']]) {
  console.log(`部署前檢查：${label}`);
  try {
    execFileSync('npm', ['run', script], { stdio: 'inherit' });
  } catch {
    console.error(`部署前檢查失敗（${label}），停止部署，正式站維持原版本`);
    process.exit(1);
  }
}
console.log('部署前檢查通過');
