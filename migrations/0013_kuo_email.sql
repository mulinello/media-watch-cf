-- 2026-12-23 Stephen 提供郭燕蓉（副總經理）的登入帳號 roseline0126@gmail.com。
-- 把 0003 建的佔位帳號 kuo.placeholder@example.com 改成正式 email（沿用 vp、企整），不另建一筆。
-- 若正式帳號已存在（例如已從帳號頁新增），則不動，只停用佔位帳號。
UPDATE client_assign SET user_email = 'roseline0126@gmail.com'
  WHERE user_email = 'kuo.placeholder@example.com'
    AND NOT EXISTS (SELECT 1 FROM users WHERE email = 'roseline0126@gmail.com');
UPDATE users SET email = 'roseline0126@gmail.com', name = '郭燕蓉（副總經理）'
  WHERE email = 'kuo.placeholder@example.com'
    AND NOT EXISTS (SELECT 1 FROM users WHERE email = 'roseline0126@gmail.com');
UPDATE users SET status = 'disabled' WHERE email = 'kuo.placeholder@example.com';
