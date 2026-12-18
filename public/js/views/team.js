// 帳號管理（只有系統管理員）：新增同仁、改角色與部門、停用；部門可新增。
// 同仁要能登入，還需要在 Cloudflare Access 政策裡允許他的 Google 帳號。
import { el, td, table, empty, icon } from '../dom.js';
import { api } from '../api.js';
import { me, ROLE_LABEL, ROLE_HINT } from '../me.js';
import { twTime } from './usage-labels.js';
import { fold } from './fold.js';
import { kpi, kpis } from './viz.js';

const ROLES = ['sales', 'vp', 'gm', 'admin'];
const STATUS = { active: '啟用', disabled: '停用' };

const post = (body) => api('/api/users', body);

// 主管（總經理、副總經理）只能管理業務：角色固定為業務；副總經理的部門固定為本部門
function roleSelect(value, label, roles = ROLES) {
  return el('select', { class: 'field', 'aria-label': label, disabled: roles.length === 1 ? true : null }, ...roles.map((r) => el('option', { value: r, selected: r === value ? true : null }, ROLE_LABEL[r])));
}
function deptSelect(depts, value, label, fixed = null) {
  if (fixed) return el('select', { class: 'field', 'aria-label': label, disabled: true }, el('option', { value: fixed }, fixed));
  return el('select', { class: 'field', 'aria-label': label }, el('option', { value: '' }, '不分部門'), ...depts.map((d) => el('option', { value: d, selected: d === value ? true : null }, d)));
}

export default async function team() {
  const root = el('div');
  await draw(root);
  return root;
}

async function draw(root) {
  const go = () => draw(root);
  const { users, departments, canManage, dept: myDept } = await api('/api/users');
  const admin = canManage === 'all';
  const roles = admin ? ROLES : ['sales'];
  const fixedDept = admin ? null : myDept; // 副總經理有部門；總經理沒有，可選部門
  const msg = el('div', { role: 'status', 'aria-live': 'polite' });
  const say = (text, kind = 'ok') => msg.replaceChildren(el('div', { class: `notice ${kind}` }, text));

  // ---- 新增同仁 ----
  const email = el('input', { type: 'email', class: 'field', placeholder: 'Google 帳號 email', 'aria-label': '新同仁 email', autocomplete: 'off', maxlength: '120' });
  const name = el('input', { type: 'text', class: 'field', placeholder: '姓名', 'aria-label': '新同仁姓名', maxlength: '40' });
  const role = roleSelect('sales', '新同仁角色', roles);
  const dept = deptSelect(departments, '', '新同仁部門', fixedDept);
  const add = el('button', { type: 'submit', class: 'btn primary' }, icon('plus'), admin ? '新增同仁' : '新增業務');
  const form = el('form', { class: 'filters' }, email, name, role, dept, add);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    add.disabled = true;
    try {
      await post({ email: email.value.trim(), name: name.value.trim(), role: role.value, dept: dept.value || null, status: 'active' });
      go();
    } catch (err) {
      say(err.message, 'error');
      add.disabled = false;
    }
  });

  // ---- 同仁列表：改完按該列「儲存」 ----
  const rows = users.map((u) => {
    const nm = el('input', { type: 'text', value: u.name || '', maxlength: '40', 'aria-label': `${u.email} 姓名` });
    // 主管看得到本部門的副總經理等非業務帳號，但只能調整業務
    const locked = !admin && u.role !== 'sales';
    const rl = roleSelect(u.role, `${u.email} 角色`, locked ? [u.role] : roles);
    const dp = deptSelect(departments, u.dept, `${u.email} 部門`, locked ? u.dept || '不分部門' : fixedDept);
    const st = el('select', { class: 'field', 'aria-label': `${u.email} 狀態` }, ...Object.entries(STATUS).map(([k, v]) => el('option', { value: k, selected: k === u.status ? true : null }, v)));
    const save = el('button', { type: 'button', class: 'btn', disabled: true }, '儲存');
    const note = el('span', { class: 'inline-msg' });
    const dirty = () => {
      save.disabled = false;
      note.textContent = '';
    };
    for (const f of [nm, rl, dp, st]) f.addEventListener('input', dirty);
    if (locked) nm.disabled = st.disabled = true;
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        await post({ email: u.email, name: nm.value.trim(), role: rl.value, dept: dp.value || null, status: st.value });
        note.className = 'inline-msg ok';
        note.textContent = '已儲存';
      } catch (err) {
        note.className = 'inline-msg error';
        note.textContent = err.message;
        save.disabled = false;
      }
    });
    const self = u.email === me.user;
    return el(
      'tr',
      { class: u.status === 'disabled' ? 'muted' : null },
      td('Email', [el('b', {}, u.email), self ? el('span', { class: 'why' }, '你自己') : null], 'title'),
      td('姓名', nm),
      td('角色', rl),
      td('部門', dp),
      td('狀態', st),
      td('最後登入', el('span', { class: 'num' }, twTime(u.last_seen))),
      td(null, locked ? null : [save, ' ', note], 'actions')
    );
  });

  // ---- 部門 ----
  const newDept = el('input', { type: 'text', class: 'field', placeholder: '新部門名稱', 'aria-label': '新部門名稱', maxlength: '20' });
  const addDept = el('button', { type: 'submit', class: 'btn' }, icon('plus'), '新增部門');
  const deptForm = el('form', { class: 'filters' }, el('span', { class: 'label' }, `目前部門：${departments.join('、') || '尚無'}`), el('span', { class: 'spacer' }), newDept, addDept);
  deptForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!newDept.value.trim()) return;
    try {
      await post({ addDepartment: newDept.value.trim() });
      go();
    } catch (err) {
      say(err.message, 'error');
    }
  });

  const count = (r) => users.filter((u) => u.role === r && u.status === 'active').length;
  root.replaceChildren(el('div', {},
    admin ? null : el('p', { class: 'label' }, myDept ? `你可以新增與調整${myDept}的業務帳號；其他角色請找系統管理員。` : '你可以新增與調整業務帳號；其他角色請找系統管理員。'),
    kpis(
      kpi('shield', '系統管理員', count('admin'), '位'),
      kpi('crown', '總經理', count('gm'), '位'),
      kpi('badge', '副總經理', count('vp'), '位', el('span', { class: 'delta muted' }, departments.join('、'))),
      kpi('user', '業務', count('sales'), '位', el('span', { class: 'delta muted' }, `停用 ${users.filter((u) => u.status === 'disabled').length} 位`))
    ),
    msg,
    users.length ? table(['Email', '姓名', '角色', '部門', '狀態', '最後登入', ''], rows) : empty('還沒有同仁', '展開「新增同仁」加入第一位。'),
    fold(admin ? '新增同仁' : '新增業務', [form, el('p', { class: 'label' }, '同仁要能登入，Cloudflare Access 的登入政策也要允許他的 Google 帳號。')], { open: !users.length }),
    admin ? fold(`部門（${departments.length}）`, deptForm) : null,
    fold('角色可以做什麼', el('ul', { class: 'plain' }, ...ROLES.slice().reverse().map((r) => el('li', {}, el('b', {}, ROLE_LABEL[r]), `：${ROLE_HINT[r]}`))))
  ));
}
