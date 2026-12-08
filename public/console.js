let renderVersion = 0;
let breakerTimer = null;
const $ = s => document.querySelector(s);
const app = $('#app');
const modal = $('#modal');
let token = '';
let csrf = '';
let authenticated = false;
let page = 'overview';
let hours = 24;

const esc = x => String(x ?? '-').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '$' + Number(n || 0).toFixed(4);
const num = n => Number(n || 0).toLocaleString(window.QuasarI18n.locale());
const date = n => new Date(n).toLocaleString(window.QuasarI18n.locale());
const t = s => window.QuasarI18n.t(s);
const icon = name => window.QuasarUI ? window.QuasarUI.icon(name) : '';

function clearBreakerTimer() {
  if (breakerTimer) {
    clearInterval(breakerTimer);
    breakerTimer = null;
  }
}

async function api(path, opts = {}) {
  const r = await fetch(path, {
    ...opts,
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      'X-Quasar-Client': '1',
      'X-CSRF-Token': csrf,
      ...opts.headers,
    },
  });
  let data;
  try {
    data = await r.json();
  } catch {
    throw Error('Сервер вернул некорректный ответ');
  }
  if (!r.ok) throw Error(data.error?.message || `Ошибка ${r.status}`);
  return data;
}

function showToast(text) {
  const toast = $('#toast');
  toast.textContent = t(text);
  toast.style.display = 'block';
  setTimeout(() => { toast.style.display = 'none'; }, 3000);
}

function dialog(html) {
  modal.classList.remove('provider-dialog');
  $('#modal-content').innerHTML = html;
  const title = modal.querySelector('h2');
  if (title) {
    title.id = 'dialog-title';
    modal.setAttribute('aria-labelledby', title.id);
  }
  if (!modal.open) modal.showModal();
  (modal.querySelector('input:not([type=checkbox]),select,textarea') || modal.querySelector('[data-close]'))?.focus();
  modal.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => modal.close()));
}

function login(message = 'Войдите в панель администратора.') {
  clearBreakerTimer();
  dialog(`<h2>Вход администратора</h2><p>${esc(message)}</p><form class="form" id="login"><label>Логин<input name="email" autocomplete="username" required placeholder="admin"></label><label>Пароль<input type="password" name="password" autocomplete="current-password" required></label><p id="loginerror" class="inline-error" role="alert"></p><button class="btn">Войти</button></form><p><a class="auth-home" href="/">На главную</a></p>`);
  $('#login').onsubmit = async e => {
    e.preventDefault();
    const button = e.target.querySelector('button');
    button.disabled = true;
    try {
      const d = await api('/auth/admin/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
      csrf = d.csrf;
      authenticated = true;
      modal.close();
      render();
    } catch (err) {
      $('#loginerror').textContent = err.message;
      button.disabled = false;
    }
  };
}

modal.addEventListener('cancel', e => { if (!authenticated) e.preventDefault(); });

const titles = {
  users: ['Пользователи', 'Аккаунты и общие квоты токенов.'],
  models: ['Модели и цены', 'Публичные имена моделей и стоимость.'],
  overview: ['Обзор', 'Все показатели вашего API в одном месте.'],
  requests: ['Запросы', 'История обращений к вашему шлюзу.'],
  keys: ['API-ключи', 'Управляйте доступом и бюджетами.'],
  channels: ['Каналы', 'Подключения к провайдерам и их состояние.'],
  settings: ['Настройки', 'Текущая конфигурация вашего шлюза.'],
};

if (Object.hasOwn(titles, location.hash.slice(1))) page = location.hash.slice(1);

function navigate(next) {
  if (!Object.hasOwn(titles, next)) return;
  page = next;
  if (location.hash !== '#' + next) history.pushState(null, '', '#' + next);
  render();
}

window.addEventListener('popstate', () => {
  const next = location.hash.slice(1) || 'overview';
  if (Object.hasOwn(titles, next)) {
    page = next;
    render();
  }
});

function heading(action = '') {
  const [title, sub] = titles[page];
  return `<div class="title-row"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${action}</div>`;
}

function loadingSkeleton(withStats = false) {
  return heading() + `<div class="skeleton-stack" aria-busy="true">${withStats ? '<div class="skeleton-grid"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>' : ''}<div class="skeleton is-panel"></div></div>`;
}

function emptyState({ iconName, title, body, actionId = '', actionLabel = '' }) {
  return `<div class="panel admin-empty">${icon(iconName)}<h2>${esc(title)}</h2><p>${esc(body)}</p>${actionId ? `<button class="btn" id="${esc(actionId)}">${icon('plus')}<span>${esc(actionLabel)}</span></button>` : ''}</div>`;
}

function table(headers, rows, emptyText = 'Пока нет данных') {
  return `<div class="table-wrap"><table><thead><tr>${headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td colspan="${headers.length}" class="empty">${esc(emptyText)}</td></tr>`}</tbody></table></div>`;
}

function openRequestModal(r) {
  const items = [
    ['ID', r.id, true],
    ['Время', date(r.ts), true],
    ['Ключ', r.key_name || '-', true],
    ['Модель', r.model, true],
    ['Канал', r.channel || '-', true],
    ['Статус', r.status === 'ok' ? t('Успешно') : t('Ошибка'), false],
    ['HTTP', r.http_status ?? '-', true],
    ['Потоковый ответ', r.stream ? t('Да') : t('Нет'), false],
    ['Задержка', `${num(r.latency_ms)} ${t('мс')}`, true],
    ['Вход / выход', `${num(r.prompt_tokens)} / ${num(r.completion_tokens)}`, true],
    ['Учёт', r.usage_estimated ? t('Оценка') : t('Usage провайдера'), false],
    ['Стоимость', money(r.cost_usd), true],
  ];
  dialog(`<h2>Подробности запроса</h2><p>Одна запись соответствует одной попытке обращения к каналу.</p><dl class="request-details">${items.map(([label, val, noI18n]) => `<div><dt>${esc(label)}</dt><dd${noI18n ? ' data-no-i18n' : ''}>${esc(val)}</dd></div>`).join('')}</dl>${r.error ? `<div class="error-box" role="alert">${esc(r.error)}</div>` : ''}<div class="row"><button type="button" class="outline" data-close>Закрыть</button></div>`);
}

function usageTable(rows, emptyText = 'Пока нет данных') {
  return table(
    ['Время', 'Ключ', 'Модель', 'Канал', 'Статус', 'Вход / выход', 'Задержка', 'Стоимость', 'Действие'],
    rows.map(r => `<tr>
      <td>${esc(date(r.ts))}</td>
      <td data-no-i18n>${esc(r.key_name)}</td>
      <td class="mono">${esc(r.model)}</td>
      <td class="mono">${esc(r.channel || '-')}</td>
      <td><span class="badge ${r.status === 'ok' ? 'ok' : 'error'}">${r.status === 'ok' ? 'Успешно' : 'Ошибка'}</span></td>
      <td>${num(r.prompt_tokens)} / ${num(r.completion_tokens)}</td>
      <td>${num(r.latency_ms)} мс</td>
      <td class="mono">${esc(money(r.cost_usd))}</td>
      <td><button class="outline trace" data-id="${esc(r.id)}">Подробнее</button></td>
    </tr>`),
    emptyText,
  );
}

function bindTraceButtons(container, rows) {
  container.querySelectorAll('.trace').forEach(b => {
    b.onclick = () => {
      const row = rows.find(x => String(x.id) === b.dataset.id);
      if (row) openRequestModal(row);
    };
  });
}

function renderBarBreakdown({ title, subtitle, rows, emptyText, summaryLabel, tableHeaders, tableRows }) {
  if (!rows.length) {
    return `<section class="panel"><div class="panel-head"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div></div><p class="empty">${esc(emptyText)}</p></section>`;
  }
  const maxVal = Math.max(...rows.map(r => r.value), 1);
  return `<section class="panel">
    <div class="panel-head"><div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div></div>
    <div class="bar-list">${rows.map(r => {
      const pct = Math.max(4, Math.round((r.value / maxVal) * 100));
      return `<div class="bar-row">
        <div class="bar-row-head">
          <span class="bar-row-title mono" data-no-i18n>${esc(r.label)}</span>
          <span class="bar-row-meta">${r.metaHtml}</span>
        </div>
        <div class="bar-track" aria-hidden="true"><div class="bar-fill${r.hasError ? ' has-errors' : ''}" style="width:${pct}%"></div></div>
      </div>`;
    }).join('')}</div>
    <details class="chart-data"><summary>${esc(summaryLabel)}</summary>${table(tableHeaders, tableRows, emptyText)}</details>
  </section>`;
}

function attachValidation(form, validators) {
  const summary = form.querySelector('.error-summary');
  const fields = [...Object.keys(validators)].map(name => form.elements[name]).filter(Boolean);

  function setFieldError(el, msg) {
    const errEl = document.getElementById(`${el.name}-error`);
    if (msg) {
      el.setAttribute('aria-invalid', 'true');
      if (errEl) errEl.textContent = t(msg);
    } else {
      el.removeAttribute('aria-invalid');
      if (errEl) errEl.textContent = '';
    }
  }

  function validateField(el) {
    const fn = validators[el.name];
    if (!fn) return '';
    const msg = fn(el.value, form) || '';
    setFieldError(el, msg);
    return msg;
  }

  for (const el of fields) {
    el.addEventListener('blur', () => validateField(el));
    el.addEventListener('input', () => {
      if (el.getAttribute('aria-invalid') === 'true') validateField(el);
    });
  }

  return function validateAll() {
    const problems = [];
    for (const el of fields) {
      const msg = validateField(el);
      if (msg) problems.push({ el, msg });
    }
    if (!summary) return problems.length === 0;
    if (problems.length) {
      summary.innerHTML = `<strong>${esc(t('Исправьте ошибки в форме'))}</strong><ul>${problems.map(p => `<li><a href="#field-${esc(p.el.name)}" data-focus="${esc(p.el.name)}">${esc(t(p.msg))}</a></li>`).join('')}</ul>`;
      summary.querySelectorAll('[data-focus]').forEach(a => {
        a.onclick = e => {
          e.preventDefault();
          form.elements[a.dataset.focus]?.focus();
        };
      });
      summary.focus();
      return false;
    }
    summary.innerHTML = '';
    return true;
  };
}

function budgetCell(k) {
  const spent = money(k.spentUsd);
  if (k.limitUsd === null) {
    return `<div class="budget-values">${esc(spent)} / Без лимита</div>`;
  }
  const limit = Number(k.limitUsd);
  const pct = limit > 0 ? Math.min(100, Math.round((Number(k.spentUsd || 0) / limit) * 100)) : 100;
  const cls = pct >= 100 ? ' is-danger' : pct >= 80 ? ' is-warn' : '';
  return `<div class="budget-cell">
    <div class="budget-values">${esc(spent)} / ${esc(money(limit))} (${pct}%)</div>
    <div class="meter" aria-hidden="true"><div class="meter-fill${cls}" style="width:${pct}%"></div></div>
  </div>`;
}

function formatBreaker(c) {
  const b = c.breaker || { open: false, failures: 0, openUntil: null, lastError: null };
  if (b.open) {
    const leftSec = b.openUntil ? Math.max(0, Math.ceil((b.openUntil - Date.now()) / 1000)) : 0;
    return {
      isOpen: true,
      stateText: leftSec > 0 ? `${t('Открыт')} · ${t(`Повтор через ${leftSec} с`)}` : t('Открыт'),
      failuresText: t(`${b.failures || 0} сбоев`),
      errorText: b.lastError || t('Ошибок канала не зарегистрировано'),
    };
  }
  return {
    isOpen: false,
    stateText: t('Закрыт'),
    failuresText: b.failures ? t(`${b.failures} сбоев`) : t('0 сбоев'),
    errorText: b.lastError || t('Ошибок канала не зарегистрировано'),
  };
}

async function render() {
  clearBreakerTimer();
  const version = ++renderVersion;
  if (!authenticated) {
    login();
    return;
  }
  $('#connection').textContent = 'Подключено';
  $('#crumb').textContent = titles[page][0];
  document.querySelectorAll('nav button').forEach(b => {
    b.classList.toggle('active', b.dataset.page === page);
    if (b.dataset.page === page) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (version !== renderVersion) return;
  app.innerHTML = loadingSkeleton(page === 'overview');

  try {
    if (page === 'overview') {
      const [s, u] = await Promise.all([api('/admin/summary?hours=' + hours), api('/admin/usage?limit=8')]);
      if (version !== renderVersion) return;

      const byChannel = (s.byChannel || []).map(c => ({
        label: c.channel || '-',
        value: Number(c.requests || 0),
        hasError: Number(c.errors || 0) > 0,
        metaHtml: `${num(c.requests)} ${esc(t('Запросов'))}${c.errors ? ` · <span class="badge error">${esc(t(`Ошибки: ${c.errors}`))}</span>` : ''}`,
      }));
      const byModel = (s.byModel || []).slice(0, 8).map(m => ({
        label: m.model,
        value: Number(m.requests || 0),
        hasError: false,
        metaHtml: `${num(m.requests)} · ${esc(money(m.cost_usd))}`,
      }));

      app.innerHTML = heading(`<select id="hours" class="period-select" aria-label="Период"><option value="1">1 час</option><option value="24">24 часа</option><option value="168">7 дней</option><option value="720">30 дней</option></select>`) +
        `<div class="stats">
          <div class="stat is-primary"><small>ВСЕГО ЗАПРОСОВ</small><strong>${num(s.requests)}</strong><span>За выбранный период</span></div>
          <div class="stat"><small>ТОКЕНЫ НА ВХОДЕ</small><strong>${num(s.promptTokens)}</strong><span>Обработано шлюзом</span></div>
          <div class="stat"><small>ТОКЕНЫ НА ВЫХОДЕ</small><strong>${num(s.completionTokens)}</strong><span>Ответы моделей</span></div>
          <div class="stat"><small>РАСХОДЫ</small><strong>${esc(money(s.costUsd))}</strong><span class="${s.errors ? 'is-error-count' : ''}">${num(s.errors)} ошибок</span></div>
        </div>
        <div class="admin-split">
          ${renderBarBreakdown({
            title: 'Каналы за период',
            subtitle: 'Распределение по каналам',
            rows: byChannel,
            emptyText: 'Нет данных по каналам',
            summaryLabel: 'Показать таблицу каналов',
            tableHeaders: ['Канал', 'Запросов', 'Ошибок'],
            tableRows: (s.byChannel || []).map(c => `<tr><td class="mono">${esc(c.channel || '-')}</td><td>${num(c.requests)}</td><td>${num(c.errors)}</td></tr>`),
          })}
          ${renderBarBreakdown({
            title: 'Топ моделей',
            subtitle: 'Популярные модели и оценочная стоимость',
            rows: byModel,
            emptyText: 'Нет данных по моделям',
            summaryLabel: 'Показать таблицу моделей',
            tableHeaders: ['Модель', 'Запросов', 'Вход / выход', 'Стоимость'],
            tableRows: (s.byModel || []).slice(0, 8).map(m => `<tr><td class="mono">${esc(m.model)}</td><td>${num(m.requests)}</td><td>${num(m.prompt_tokens)} / ${num(m.completion_tokens)}</td><td class="mono">${esc(money(m.cost_usd))}</td></tr>`),
          })}
        </div>
        <div class="panel">
          <div class="panel-head"><div><h2>Последние запросы</h2><p>Недавняя активность вашего шлюза</p></div><button class="outline" id="all-requests">Все запросы</button></div>
          ${usageTable(u, 'Пока нет запросов за выбранный период')}
        </div>`;

      $('#hours').value = hours;
      $('#hours').onchange = e => { hours = Number(e.target.value); render(); };
      $('#all-requests').onclick = () => go('requests');
      bindTraceButtons(app, u);
    }

    if (page === 'requests') {
      const rows = await api('/admin/usage?limit=100');
      if (version !== renderVersion) return;
      const channels = [...new Set(rows.map(r => r.channel).filter(Boolean))].sort();
      app.innerHTML = heading('<button class="outline" id="export-csv">Экспорт CSV</button>') +
        `<div class="panel">
          <p>Последние 100 записей, включая попытки fallback</p>
          <div class="request-toolbar">
            <input type="search" id="request-search" aria-label="Поиск по модели или ключу" placeholder="Поиск по модели или ключу">
            <select id="request-channel" aria-label="Канал"><option value="">Все каналы</option>${channels.map(c => `<option value="${esc(c)}" data-no-i18n>${esc(c)}</option>`).join('')}</select>
            <select id="request-status" aria-label="Статус"><option value="">Все статусы</option><option value="ok">Успешно</option><option value="error">Ошибка</option></select>
            <select id="request-stream" aria-label="Поток"><option value="">Любой режим</option><option value="1">Stream</option><option value="0">JSON</option></select>
            <select id="request-sort" aria-label="Сортировка"><option value="ts">По времени</option><option value="latency">По задержке</option><option value="cost">По стоимости</option><option value="tokens">По токенам</option></select>
            <button type="button" class="outline" id="request-reset" hidden>Сбросить фильтры</button>
          </div>
          <div class="request-summary-bar"><span id="request-count" role="status"></span></div>
          <div id="request-table"></div>
        </div>`;
      requestTools(rows, $('#request-table'));
    }

    if (page === 'keys') {
      const data = await api('/admin/keys');
      if (version !== renderVersion) return;
      if (!data.keys.length) {
        app.innerHTML = heading(`<button class="btn" id="create">${icon('plus')}<span>Создать ключ</span></button>`) +
          emptyState({
            iconName: 'keys',
            title: 'Пока нет ключей',
            body: 'Создайте первый API-ключ, чтобы выдавать доступ к моделям.',
            actionId: 'empty-create-key',
            actionLabel: 'Создать первый ключ',
          });
        $('#create').onclick = createKey;
        $('#empty-create-key').onclick = createKey;
        return;
      }
      app.innerHTML = heading(`<button class="btn" id="create">${icon('plus')}<span>Создать ключ</span></button>`) +
        `<div class="panel"><div class="panel-head"><div><h2>Ваши ключи</h2><p>Ключ отображается полностью только при создании</p></div></div>
        ${table(
          ['Название', 'Ключ', 'Бюджет', 'Статус', 'Создан', 'Действие'],
          data.keys.map(k => {
            const exhausted = k.limitUsd !== null && Number(k.spentUsd) >= Number(k.limitUsd);
            const statusClass = k.disabled ? 'error' : exhausted ? 'warn' : 'ok';
            const statusLabel = k.disabled ? 'Отключён' : exhausted ? 'Исчерпан' : 'Активен';
            return `<tr>
              <td data-no-i18n><b>${esc(k.name)}</b></td>
              <td class="mono">${esc(k.prefix)}</td>
              <td>${budgetCell(k)}</td>
              <td><span class="badge ${statusClass}">${statusLabel}</span></td>
              <td>${esc(date(k.createdAt))}</td>
              <td><div class="table-actions">
                <button class="outline toggle ${k.disabled ? '' : 'danger'}" data-id="${esc(k.id)}" data-disabled="${!k.disabled}">${k.disabled ? 'Включить' : 'Отключить'}</button>
                <button class="outline budget" data-id="${esc(k.id)}" data-limit="${k.limitUsd ?? ''}">Лимит</button>
                <button class="outline routes" data-id="${esc(k.id)}">Маршруты</button>
              </div></td>
            </tr>`;
          }),
          'Пока нет ключей',
        )}</div>`;
      $('#create').onclick = createKey;
      document.querySelectorAll('.toggle').forEach(b => b.onclick = async () => {
        try {
          await api('/admin/keys/' + b.dataset.id, { method: 'PATCH', body: JSON.stringify({ disabled: b.dataset.disabled === 'true' }) });
          render();
        } catch (e) {
          showToast(e.message);
        }
      });
      document.querySelectorAll('.budget').forEach(b => b.onclick = () => editBudget(b.dataset.id, b.dataset.limit));
      document.querySelectorAll('.routes').forEach(b => b.onclick = () => editRoutes(b.dataset.id, data.keys.find(k => String(k.id) === b.dataset.id).channels));
    }

    if (page === 'channels') {
      const d = await api('/admin/channels');
      if (version !== renderVersion) return;
      if (!d.channels.length) {
        app.innerHTML = heading(`<button class="btn" id="channel-add">${icon('plus')}<span>Добавить канал</span></button>`) +
          emptyState({
            iconName: 'channels',
            title: 'Пока нет каналов',
            body: 'Добавьте первый канал провайдера для маршрутизации запросов.',
            actionId: 'empty-add-channel',
            actionLabel: 'Добавить первый канал',
          });
        $('#channel-add').onclick = () => editChannel();
        $('#empty-add-channel').onclick = () => editChannel();
        return;
      }

      const paintChannelCards = () => {
        const grid = d.channels.map(c => {
          const br = formatBreaker(c);
          const badgeClass = c.enabled && c.hasKey && !br.isOpen ? 'ok' : br.isOpen ? 'error' : !c.enabled ? 'warn' : 'error';
          const badgeText = br.isOpen ? 'Пауза' : !c.enabled ? 'Отключён' : !c.hasKey ? 'Нет ключа' : 'Настроен';
          return `<article class="channel">
            <div class="channel-top"><h3>${esc(c.id)}</h3><span class="badge ${badgeClass}">${badgeText}</span></div>
            <p class="mono channel-meta">${esc(c.baseUrl)}</p>
            <p class="channel-meta">${esc(c.type.toUpperCase())} · Приоритет ${esc(c.priority)} · ${esc(c.apiKey || 'ключ не задан')}</p>
            <div class="row">${c.models.slice(0,6).map(m => `<span class="tag mono">${esc(m)}</span>`).join('')}${c.models.length>6?`<span class="tag">+${c.models.length-6}</span>`:''}</div>
            <div class="breaker-strip${br.isOpen ? ' is-open' : ''}">
              <div class="breaker-head"><span data-breaker-state="${esc(c.id)}">${esc(br.stateText)}</span><span data-no-i18n>${esc(br.failuresText)}</span></div>
              <p class="breaker-error" data-no-i18n>${esc(br.errorText)}</p>
            </div>
            <div class="channel-actions">
              <button class="outline test" data-id="${esc(c.id)}">Проверить канал</button>
              <button class="outline edit-channel" data-id="${esc(c.id)}">Настроить</button>
            </div>
          </article>`;
        }).join('');
        app.innerHTML = heading(`<button class="btn" id="channel-add">${icon('plus')}<span>Добавить канал</span></button>`) + `<div class="grid">${grid}</div>`;
        $('#channel-add').onclick = () => editChannel();
        document.querySelectorAll('.test').forEach(b => b.onclick = () => testChannel(b.dataset.id));
        document.querySelectorAll('.edit-channel').forEach(b => b.onclick = () => editChannel(d.channels.find(c => c.id === b.dataset.id)));
      };

      paintChannelCards();
      if (d.channels.some(c => c.breaker?.open && c.breaker?.openUntil > Date.now())) {
        breakerTimer = setInterval(() => {
          if (page !== 'channels' || !authenticated) {
            clearBreakerTimer();
            return;
          }
          for (const c of d.channels) {
            const el = app.querySelector(`[data-breaker-state="${CSS.escape(c.id)}"]`);
            if (el) el.textContent = formatBreaker(c).stateText;
          }
        }, 1000);
      }
    }

    if (page === 'users') {
      const [d, quotaQueue, accessQueue] = await Promise.all([api('/admin/users'), api('/admin/quota-requests'), api('/admin/access-requests')]);
      if (version !== renderVersion) return;
      const requestsPanel = (kind, title, requests) => `<section class="panel"><div class="panel-head"><h2>${t(title)}</h2><span class="badge">${num(requests.length)}</span></div><p>${t(kind === 'quota' ? 'Измените общую квоту в настройках аккаунта, затем отметьте запрос рассмотренным. Закрытие запроса само по себе не начисляет токены.' : 'Обращения о доступе не подтверждают владение аккаунтом. Свяжитесь с пользователем и проверьте его личность вне этой формы; закрытие обращения не меняет пароль.')}</p>${requests.length ? table([t('Аккаунт'), t('Запрос'), t('Дата'), t('Действия')], requests.map(r => `<tr><td data-no-i18n>${esc(r.email)}</td><td>${kind === 'quota' ? `<strong>${num(r.requestedTokens)} ${t('токенов')}</strong>` : ''}<p class="request-message" data-no-i18n>${esc(r.message)}</p></td><td>${date(r.createdAt)}</td><td><div class="row">${kind === 'quota' ? `<button class="outline user-edit" data-id="${r.userId}">${t('Настроить квоту')}</button>` : ''}<button class="outline request-close" data-kind="${kind}" data-id="${r.id}" data-status="resolved">${t('Рассмотрено')}</button><button class="subtle request-close" data-kind="${kind}" data-id="${r.id}" data-status="declined">${t('Отклонить')}</button></div></td></tr>`)) : `<p>${t('Новых запросов нет.')}</p>`}</section>`;
      app.innerHTML = heading() + requestsPanel('quota', 'Запросы дополнительной квоты', quotaQueue.requests) + requestsPanel('access', 'Обращения о доступе', accessQueue.requests) + `<div class="panel">${table(
        ['Аккаунт', 'Роль', 'Квота', 'Использовано', 'Остаток', 'Действие'],
        d.users.map(u => `<tr>
          <td data-no-i18n>${esc(u.email)}</td>
          <td>${esc(u.role)}${u.disabled ? ' · <span class="badge error">Заблокирован</span>' : ''}</td>
          <td>${num(u.quota)}</td>
          <td>${num(u.spent)}</td>
          <td>${num(u.remaining)}</td>
          <td>${u.role === 'admin' ? '' : `<button class="outline user-edit" data-id="${esc(u.id)}">Настроить</button>`}</td>
        </tr>`),
      )}</div>`;
      document.querySelectorAll('.user-edit').forEach(b => b.onclick = () => editUser(d.users.find(u => String(u.id) === b.dataset.id)));
      document.querySelectorAll('.request-close').forEach(b => b.onclick = async () => {
        b.disabled = true;
        try { await api(`/admin/${b.dataset.kind}-requests/${b.dataset.id}`, {method:'PATCH', body:JSON.stringify({status:b.dataset.status})}); await render(); showToast('Запрос рассмотрен'); }
        catch (err) { b.disabled = false; showToast(err.message); }
      });
    }

    if (page === 'models') {
      const d = await api('/admin/models');
      if (version !== renderVersion) return;
      app.innerHTML = heading(`<button class="btn" id="model-add">${icon('plus')}<span>Добавить алиас</span></button>`) +
        `<div class="panel"><p>Цены указаны за 1M токенов в USD. Каналы применяются в порядке приоритета.</p>
        ${table(
          ['Модель', 'Модель провайдера', 'Каналы', 'Вход / 1M', 'Выход / 1M', 'Запросы за 24 часа', 'Действие'],
          d.models.map(m => `<tr>
            <td class="mono">${esc(m.id)}</td>
            <td class="mono">${esc(m.upstream)}</td>
            <td class="mono">${m.channels.map(c => esc(c.id) + ' (P' + c.priority + ')').join(', ') || '-'}</td>
            <td>${m.pricing ? esc(money(m.pricing.prompt)) : 'Не указана'}</td>
            <td>${m.pricing ? esc(money(m.pricing.completion)) : 'Не указана'}</td>
            <td>${num(m.requests)}</td>
            <td><button class="outline model-edit" data-id="${esc(m.id)}">Редактировать</button></td>
          </tr>`),
        )}</div>`;
      $('#model-add').onclick = () => editModel(d);
      document.querySelectorAll('.model-edit').forEach(b => b.onclick = () => editModel(d, d.models.find(m => m.id === b.dataset.id)));
    }

    if (page === 'settings') {
      const d = await api('/admin/config');
      if (version !== renderVersion) return;
      app.innerHTML = heading() + `<div class="panel"><h2>Конфигурация сервера</h2><p>Для изменения параметров отредактируйте config.yaml и перезапустите сервер.</p><pre class="config-pre">${esc(JSON.stringify(d, null, 2))}</pre></div>`;
    }
  } catch (e) {
    if (version !== renderVersion) return;
    $('#connection').textContent = 'Ошибка подключения';
    app.innerHTML = heading() + `<div class="error-box" role="alert">${esc(e.message)}</div>`;
  }
}

function go(p) { navigate(p); }
document.querySelectorAll('nav button').forEach(b => b.onclick = () => go(b.dataset.page));
$('#refresh').onclick = render;
$('#logout').onclick = async () => {
  try {
    await api('/auth/logout', { method: 'POST', body: '{}' });
    renderVersion++;
    authenticated = false;
    csrf = '';
    app.replaceChildren();
    login();
  } catch (e) {
    showToast(e.message);
  }
};

function createKey() {
  dialog(`<h2>Новый API-ключ</h2><p>Создайте ключ для доступа к шлюзу.</p><form class="form" id="keyform" novalidate>
    <div class="error-summary" role="alert" tabindex="-1"></div>
    <label id="field-name">Название<input name="name" required maxlength="100" placeholder="Например, мой проект" aria-describedby="name-error"><p class="field-error" id="name-error"></p></label>
    <label id="field-limit">Лимит в USD · необязательно<input name="limit" type="number" min="0" step="any" placeholder="Без лимита" aria-describedby="limit-error"><p class="field-error" id="limit-error"></p></label>
    <div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Создать</button></div>
  </form>`);
  const form = $('#keyform');
  const validate = attachValidation(form, {
    name: v => !v.trim() ? 'Укажите название ключа' : '',
    limit: v => v !== '' && (Number.isNaN(Number(v)) || Number(v) < 0) ? 'Лимит должен быть неотрицательным числом' : '',
  });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!validate()) return;
    const f = new FormData(form);
    try {
      const k = await api('/admin/keys', { method: 'POST', body: JSON.stringify({ name: f.get('name').trim(), limitUsd: f.get('limit') === '' ? null : Number(f.get('limit')) }) });
      dialog(`<h2>Ключ создан</h2><p>Сохраните его сейчас: повторно показать ключ невозможно.</p><pre id="newkey" class="config-pre">${esc(k.key)}</pre><div class="row"><button class="btn" id="copykey">Скопировать</button><button class="outline" data-close>Готово</button></div>`);
      $('#copykey').onclick = async () => {
        try {
          await navigator.clipboard.writeText(k.key);
          showToast('Ключ скопирован');
        } catch {
          showToast('Выделите и скопируйте ключ вручную');
        }
      };
      render();
    } catch (err) {
      showToast(err.message);
    }
  };
}

function editBudget(id, limit) {
  dialog(`<h2>Лимит расходов</h2><p>Оставьте поле пустым, чтобы убрать лимит.</p><form class="form" id="budgetform" novalidate>
    <div class="error-summary" role="alert" tabindex="-1"></div>
    <label id="field-limit">Лимит в USD<input name="limit" type="number" min="0" step="any" value="${esc(limit)}" aria-describedby="limit-error"><p class="field-error" id="limit-error"></p></label>
    <div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Сохранить</button></div>
  </form>`);
  const form = $('#budgetform');
  const validate = attachValidation(form, {
    limit: v => v !== '' && (Number.isNaN(Number(v)) || Number(v) < 0) ? 'Лимит должен быть неотрицательным числом' : '',
  });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!validate()) return;
    const v = new FormData(form).get('limit');
    try {
      await api('/admin/keys/' + id, { method: 'PATCH', body: JSON.stringify({ limitUsd: v === '' ? null : Number(v) }) });
      modal.close();
      render();
    } catch (err) {
      showToast(err.message);
    }
  };
}

function testChannel(id) {
  dialog(`<h2>Проверить канал</h2><p>Будет отправлен реальный запрос провайдеру; он может быть платным.</p><form class="form" id="testform"><label>Модель<input name="model" placeholder="По умолчанию"></label><div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Отправить запрос</button></div></form><div id="testresult-wrap"></div>`);
  $('#testform').onsubmit = async e => {
    e.preventDefault();
    const btn = e.target.querySelector('.btn');
    btn.disabled = true;
    const m = new FormData(e.target).get('model');
    const wrap = $('#testresult-wrap');
    wrap.innerHTML = `<div class="test-result" role="status"><span>Запрос выполняется…</span></div>`;
    try {
      const r = await api('/admin/channels/' + encodeURIComponent(id) + '/test', { method: 'POST', body: JSON.stringify(m ? { model: m } : {}) });
      if (r.ok) {
        wrap.innerHTML = `<div class="test-result is-ok" role="status">
          <div class="test-result-head"><span class="badge ok">Канал работает</span><span class="mono">${num(r.latencyMs)} мс</span></div>
          <dl class="request-details">
            <div><dt>Модель</dt><dd data-no-i18n>${esc(r.model || '-')}</dd></div>
            <div><dt>Ответ</dt><dd data-no-i18n>${esc(r.content ?? '-')}</dd></div>
          </dl>
          <details class="chart-data"><summary>Сырой ответ сервера</summary><pre data-no-i18n>${esc(JSON.stringify(r, null, 2))}</pre></details>
        </div>`;
      } else {
        wrap.innerHTML = `<div class="test-result is-error" role="alert">
          <div class="test-result-head"><span class="badge error">Ошибка проверки</span><span class="mono">${num(r.latencyMs)} мс</span></div>
          <p class="breaker-error" data-no-i18n>${esc(r.error?.message || 'Ошибка')}</p>
          <details class="chart-data"><summary>Сырой ответ сервера</summary><pre data-no-i18n>${esc(JSON.stringify(r, null, 2))}</pre></details>
        </div>`;
      }
    } catch (err) {
      wrap.innerHTML = `<div class="test-result is-error" role="alert"><strong>Ошибка проверки</strong><p class="breaker-error" data-no-i18n>${esc(err.message)}</p></div>`;
    } finally {
      btn.disabled = false;
    }
  };
}

async function editRoutes(id, current) {
  try {
    const d = await api('/admin/channels');
    dialog(`<h2>Маршруты ключа</h2><p>Выберите, какие каналы доступны этому ключу. При сбое используется следующий разрешённый канал по приоритету.</p><form class="form" id="routesform">
      <label class="check-row"><input type="checkbox" name="all" ${current === null ? 'checked' : ''}><span>Все каналы</span></label>
      ${d.channels.map(c => `<label class="check-row"><input type="checkbox" name="channels" value="${esc(c.id)}" ${current === null || current.includes(c.id) ? 'checked' : ''}><span data-no-i18n>${esc(c.id)}</span></label>`).join('')}
      <div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Сохранить</button></div>
    </form>`);
    $('#routesform').onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        await api('/admin/keys/' + id + '/routes', { method: 'PUT', body: JSON.stringify({ channels: f.has('all') ? null : f.getAll('channels') }) });
        modal.close();
        showToast('Маршруты сохранены');
        render();
      } catch (err) {
        showToast(err.message);
      }
    };
  } catch (e) {
    showToast(e.message);
  }
}

function editChannel(c) {
  const fresh=!c;
  c=c||{id:'',type:'openai',baseUrl:'https://api.openai.com/v1',priority:10,models:[],modelMap:{},enabled:true,discoverModels:false};
  const selected=new Set(c.models),known=new Set(c.models);let generation=0,loading=false;
  dialog(`<h2>${fresh?'Подключить провайдера':esc(c.id)}</h2><p>Канал — подключение к одному провайдеру. У него могут быть свой адрес API, ключ и много моделей.</p><form class="form provider-form" id="channel-form" novalidate>
  <div class="error-summary" role="alert" tabindex="-1"></div><div class="provider-columns"><section class="provider-connection"><h3>Подключение</h3>
  <label>ID подключения<input name="id" value="${esc(c.id)}" ${fresh?'':'readonly'} required pattern="[a-zA-Z0-9_-]{1,60}" maxlength="60" placeholder="my-provider"><small>Название для вас и истории запросов: латиница, цифры, дефис или подчёркивание.</small></label>
  <label>Формат API<select name="type"><option value="openai">OpenAI-совместимый</option><option value="anthropic">Anthropic</option><option value="gemini">Gemini</option></select><small>Выберите формат запросов провайдера. Сторонние сервисы часто используют OpenAI-совместимый API.</small></label>
  <label id="gemini-api-field" ${c.type==='gemini'?'':'hidden'}>Gemini API<select name="geminiApi"><option value="generateContent">generateContent</option><option value="interactions">Interactions API</option></select><small>Способ отправки запросов Gemini. Используйте режим, который поддерживает ваш адрес API.</small></label>
  <label>Адрес API (Base URL)<input name="baseUrl" type="url" value="${esc(c.baseUrl)}" required placeholder="https://provider.example/v1"><small>Адрес из документации провайдера, без /chat/completions. Для OpenAI обычно заканчивается на /v1.</small></label>
  <label>API-ключ<input name="key" type="password" autocomplete="new-password" ${fresh?'required':''}><small>${fresh?'Ключ доступа от провайдера. Запрос списка моделей выполняется сервером.':'Пустое поле сохраняет текущий ключ. При смене домена или формата API введите ключ заново.'}</small></label>
  <button type="button" class="outline" id="provider-load">Загрузить модели</button><p class="provider-feedback" id="provider-feedback" role="status" aria-live="polite">Укажите адрес и ключ, затем загрузите список. Сохранение выполняется отдельно.</p>
  </section><section class="provider-selection"><div class="provider-section-head"><h3>Модели провайдера</h3><span id="provider-count"></span></div><label>Поиск модели<input type="search" id="provider-search" placeholder="Название или ID модели" maxlength="200"></label><div class="provider-bulk"><button type="button" class="outline" id="provider-select">Выбрать найденные</button><button type="button" class="outline" id="provider-clear">Снять весь выбор</button><label class="check-row"><input type="checkbox" id="provider-selected-only"><span>Только выбранные</span></label></div><div id="provider-model-list" class="provider-model-list" role="group" aria-label="Выбор моделей"></div><p id="provider-list-note" class="provider-help"></p>
  <details class="provider-manual"><summary>Добавить ID или шаблон вручную</summary><p>Если список недоступен, вставьте ID из документации. Несколько ID можно разделить запятыми или переносами строк. Шаблон * разрешает все модели, gpt-* — имена с таким началом.</p><label>Модели<textarea id="provider-manual" rows="2" placeholder="model-one, model-two"></textarea></label><button type="button" class="outline" id="provider-add">Добавить в выбор</button></details>
  </section></div>
  <details class="provider-advanced"><summary>Маршрутизация и подмена моделей</summary><div class="provider-advanced-grid"><label>Приоритет<input name="priority" type="number" min="0" max="10000" step="1" value="${c.priority}" required><small>Меньшее число — раньше попытка. Например, канал с 10 пробуется раньше канала с 20. При равных значениях сохраняется порядок каналов.</small></label><div><label class="check-row"><input type="checkbox" name="enabled" ${c.enabled?'checked':''}><span>Канал включён</span></label><p class="provider-help">Выключенный канал сохраняется, но не участвует в отправке запросов.</p><label class="check-row"><input type="checkbox" name="discoverModels" ${c.discoverModels?'checked':''}><span>Обновлять каталог автоматически</span></label><p class="provider-help">Обновляет список у провайдера в фоне. В каталог попадают только разрешённые здесь модели или совпадения с вашими шаблонами.</p></div></div><h3>Подмена имени модели</h3><p>Слева — имя, по которому модель выбирается в этом канале. Справа — ID, который получит провайдер. Например, my-model → provider-model-v2. Подмена действует только в этом канале; левое имя также должно быть разрешено в выборе моделей.</p><div id="provider-maps"></div><button type="button" class="outline" id="provider-map-add">Добавить подмену</button></details>
  <p class="inline-error" id="provider-error" role="alert"></p><div class="provider-save"><span id="provider-save-count"></span><div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn" id="provider-save">Сохранить подключение</button></div></div></form>`);
  modal.classList.add('provider-dialog');modal.addEventListener('close',()=>{generation++;modal.classList.remove('provider-dialog')},{once:true});
  const form=$('#channel-form'),fields=form.elements;fields.type.value=c.type;fields.geminiApi.value=c.geminiApi||'generateContent';
  const feedback=message=>{$('#provider-feedback').textContent=t(message)};
  const signature=()=>JSON.stringify([fields.type.value,fields.baseUrl.value,fields.key.value]);
  const filtered=()=>[...known].filter(id=>id.toLowerCase().includes($('#provider-search').value.trim().toLowerCase())&&(!$('#provider-selected-only').checked||selected.has(id))).sort();
  function draw(){const data=filtered();$('#provider-count').textContent=t('Выбрано')+': '+selected.size;$('#provider-save-count').textContent=t('Будет разрешено')+': '+selected.size;$('#provider-model-list').innerHTML=data.slice(0,150).map((id,i)=>`<label class="provider-model ${selected.has(id)?'is-selected':''}"><input type="checkbox" data-provider-model="${esc(id)}" ${selected.has(id)?'checked':''}><span class="mono" data-no-i18n>${esc(id)}</span></label>`).join('')||'<p class="empty">'+t(known.size?'Модели не найдены':'Загрузите список или добавьте ID вручную.')+'</p>';$('#provider-list-note').textContent=data.length>150?t('Показаны первые 150. Уточните поиск; массовый выбор действует на все найденные модели.') : t('Найдено моделей')+': '+data.length;$('#provider-select').disabled=!data.length;document.querySelectorAll('[data-provider-model]').forEach(box=>box.onchange=()=>{const id=box.dataset.providerModel,top=$('#provider-model-list').scrollTop;box.checked?selected.add(id):selected.delete(id);draw();const replacement=[...document.querySelectorAll('[data-provider-model]')].find(x=>x.dataset.providerModel===id);replacement?.focus({preventScroll:true});$('#provider-model-list').scrollTop=top})}
  async function load(){if(loading)return;const url=fields.baseUrl.value.trim();if(!url||(!fields.key.value.trim()&&!c.hasKey)){feedback('Укажите адрес API и ключ.');return}const version=++generation,sig=signature();loading=true;$('#provider-load').disabled=true;feedback('Загружаем модели…');try{const body={type:fields.type.value,baseUrl:url,geminiApi:fields.geminiApi.value};if(!fresh)body.channelId=c.id;if(fields.key.value.trim())body.apiKey=fields.key.value.trim();const result=await api('/admin/provider-models',{method:'POST',body:JSON.stringify(body)});if(version!==generation||!modal.open||$('#channel-form')!==form||sig!==signature())return;known.clear();for(const id of [...selected,...result.models])known.add(id);feedback(result.models.length?'Список загружен. Выберите модели и сохраните подключение.':'Провайдер вернул пустой список. Можно добавить ID вручную.');draw()}catch(err){if(version===generation&&$('#channel-form')===form)feedback(err.message)}finally{loading=false;if($('#channel-form')===form)$('#provider-load').disabled=false}}
  const changed=()=>{generation++;feedback('Параметры подключения изменились. Загрузите список заново; текущий выбор сохранён.')};fields.baseUrl.oninput=changed;fields.key.oninput=changed;fields.type.onchange=()=>{$('#gemini-api-field').hidden=fields.type.value!=='gemini';if(fresh)fields.baseUrl.value=({openai:'https://api.openai.com/v1',anthropic:'https://api.anthropic.com',gemini:'https://generativelanguage.googleapis.com'})[fields.type.value];changed()};
  $('#provider-load').onclick=load;$('#provider-search').oninput=draw;$('#provider-selected-only').onchange=draw;$('#provider-select').onclick=()=>{filtered().forEach(id=>selected.add(id));draw()};$('#provider-clear').onclick=()=>{selected.clear();draw()};$('#provider-add').onclick=()=>{const ids=$('#provider-manual').value.split(/[,\n]/).map(id=>id.trim()).filter(Boolean);if(ids.some(id=>id.length>200)||new Set([...selected,...ids]).size>5000){$('#provider-error').textContent=t('Допустимо до 5000 моделей, каждый ID — до 200 символов.');return}ids.forEach(id=>{known.add(id);selected.add(id)});$('#provider-manual').value='';draw()};
  const maps=$('#provider-maps');function addMap(from='',to=''){const row=document.createElement('div');row.className='provider-map';row.innerHTML=`<label>Имя в канале<input name="mapFrom" value="${esc(from)}" maxlength="200" placeholder="my-model"></label><label>ID у провайдера<input name="mapTo" value="${esc(to)}" maxlength="200" placeholder="provider-model-v2"></label><button type="button" class="outline" aria-label="Удалить подмену">Удалить</button>`;row.querySelector('button').onclick=()=>row.remove();maps.append(row)}Object.entries(c.modelMap||{}).forEach(([a,b])=>addMap(a,b));$('#provider-map-add').onclick=()=>addMap();
  form.onsubmit=async e=>{e.preventDefault();const error=$('#provider-error');error.textContent='';if(!form.reportValidity())return;if(!selected.size){error.textContent=t('Выберите хотя бы одну модель или добавьте ID вручную.');$('#provider-search').focus();return}if(selected.size>5000){error.textContent=t('Допустимо до 5000 моделей, каждый ID — до 200 символов.');return}const pairs=[...maps.children].map(row=>[row.querySelector('[name=mapFrom]').value.trim(),row.querySelector('[name=mapTo]').value.trim()]).filter(([a,b])=>a||b);if(pairs.some(([a,b])=>!a||!b)||new Set(pairs.map(([a])=>a)).size!==pairs.length){error.textContent=t('Заполните обе стороны подмены. Левые имена не должны повторяться.');return}const b={id:fields.id.value.trim(),type:fields.type.value,geminiApi:fields.geminiApi.value,baseUrl:fields.baseUrl.value.trim(),priority:Number(fields.priority.value),models:[...selected],modelMap:Object.fromEntries(pairs),enabled:fields.enabled.checked,discoverModels:fields.discoverModels.checked};if(fields.key.value.trim())b.apiKey=fields.key.value.trim();const button=$('#provider-save');button.disabled=true;try{await api(fresh?'/admin/channels':'/admin/channels/'+encodeURIComponent(c.id),{method:fresh?'POST':'PATCH',body:JSON.stringify(b)});modal.close();render();showToast('Канал сохранён')}catch(err){error.textContent=err.message;button.disabled=false}};
  draw();if(!fresh&&c.hasKey)load();
}

function editUser(u) {
  dialog(`<h2>${esc(u.email)}</h2><form class="form" id="userform" novalidate>
    <div class="error-summary" role="alert" tabindex="-1"></div>
    <label id="field-quota">Общая квота токенов<input name="quota" type="number" min="0" step="1" value="${u.quota}" required aria-describedby="quota-error"><p class="field-error" id="quota-error"></p></label>
    <p>Использовано: ${num(u.spent)}. Квота применяется ко всем ключам аккаунта.</p>
    <label class="check-row"><input type="checkbox" name="disabled" ${u.disabled ? 'checked' : ''}><span>Заблокировать аккаунт</span></label>
    <div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Сохранить</button></div>
  </form>`);
  const form = $('#userform');
  const validate = attachValidation(form, {
    quota: v => (!Number.isInteger(Number(v)) || Number(v) < 0) ? 'Квота должна быть неотрицательным целым числом' : '',
  });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!validate()) return;
    const f = new FormData(form);
    try {
      await api('/admin/users/' + u.id, { method: 'PATCH', body: JSON.stringify({ quota: Number(f.get('quota')), disabled: f.has('disabled') }) });
      modal.close();
      render();
    } catch (err) {
      showToast(err.message);
    }
  };
}

try {
  const d = await api('/auth/session');
  if (d.user.role === 'admin') {
    csrf = d.csrf;
    authenticated = true;
    render();
  } else {
    login('Войдите с аккаунтом администратора.');
  }
} catch {
  login();
}

window.addEventListener('quasar-language', async () => {
  if (authenticated) {
    const fields = QuasarUI.captureForm(app);
    await render();
    QuasarUI.restoreForm(app, fields);
  }
});

function editModel(data, model) {
  dialog(`<h2>${model ? 'Редактировать модель' : 'Добавить алиас'}</h2><form class="form" id="model-editor" novalidate>
    <div class="error-summary" role="alert" tabindex="-1"></div>
    <label id="field-id">Публичное имя<input name="id" value="${esc(model?.id || '')}" required ${model ? 'readonly' : ''} aria-describedby="id-error"><p class="field-error" id="id-error"></p></label>
    <label id="field-upstream">Модель провайдера<input name="upstream" value="${esc(model?.upstream || '')}" required aria-describedby="upstream-error"><p class="field-error" id="upstream-error"></p></label>
    <p>Оставьте цены пустыми, чтобы не задавать оценочную стоимость.</p>
    <label>Вход / 1M токенов (USD)<input name="prompt" type="number" min="0" step="any" value="${model?.pricing?.prompt ?? ''}"></label>
    <label>Выход / 1M токенов (USD)<input name="completion" type="number" min="0" step="any" value="${model?.pricing?.completion ?? ''}"></label>
    <p id="model-error" class="inline-error" role="alert"></p>
    <div class="row"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Сохранить</button></div>
  </form>`);
  const form = $('#model-editor');
  const validate = attachValidation(form, {
    id: v => !v.trim() ? 'Модель не задана' : '',
    upstream: v => !v.trim() ? 'Модель не задана' : '',
  });
  form.onsubmit = async e => {
    e.preventDefault();
    if (!validate()) return;
    const f = new FormData(form);
    const id = f.get('id').trim();
    const upstream = f.get('upstream').trim();
    const aliases = { ...data.aliases };
    const pricing = { ...data.pricing };
    if (id !== upstream) aliases[id] = upstream;
    else delete aliases[id];
    const p = f.get('prompt');
    const c = f.get('completion');
    try {
      if ((p === '') !== (c === '')) throw Error('Укажите обе цены или оставьте обе пустыми');
      if (p !== '') pricing[upstream] = { prompt: Number(p), completion: Number(c) };
      else delete pricing[upstream];
      await api('/admin/models', { method: 'PUT', body: JSON.stringify({ aliases, pricing }) });
      modal.close();
      render();
      showToast('Модели сохранены');
    } catch (err) {
      $('#model-error').textContent = err.message;
    }
  };
}

function requestTools(rows, container) {
  let filtered = rows;
  function update() {
    const q = $('#request-search').value.toLowerCase();
    const channel = $('#request-channel').value;
    const status = $('#request-status').value;
    const stream = $('#request-stream').value;
    const sort = $('#request-sort').value;

    const hasFilters = Boolean(q || channel || status || stream !== '' || sort !== 'ts');
    $('#request-reset').hidden = !hasFilters;

    filtered = rows.filter(r =>
      (r.model + ' ' + r.key_name + ' ' + (r.channel || '')).toLowerCase().includes(q) &&
      (!channel || r.channel === channel) &&
      (!status || r.status === status) &&
      (stream === '' || String(r.stream) === stream)
    );

    if (sort === 'latency') filtered = [...filtered].sort((a, b) => Number(b.latency_ms || 0) - Number(a.latency_ms || 0));
    else if (sort === 'cost') filtered = [...filtered].sort((a, b) => Number(b.cost_usd || 0) - Number(a.cost_usd || 0));
    else if (sort === 'tokens') filtered = [...filtered].sort((a, b) => (Number(b.prompt_tokens || 0) + Number(b.completion_tokens || 0)) - (Number(a.prompt_tokens || 0) + Number(a.completion_tokens || 0)));

    $('#request-count').textContent = `${t('Найдено записей')}: ${filtered.length}`;
    $('#export-csv').disabled = !filtered.length;
    container.innerHTML = usageTable(filtered, 'Пока нет запросов за выбранный период');
    bindTraceButtons(container, filtered);
  }

  $('#request-search').oninput = update;
  $('#request-channel').onchange = update;
  $('#request-status').onchange = update;
  $('#request-stream').onchange = update;
  $('#request-sort').onchange = update;
  $('#request-reset').onclick = () => {
    $('#request-search').value = '';
    $('#request-channel').value = '';
    $('#request-status').value = '';
    $('#request-stream').value = '';
    $('#request-sort').value = 'ts';
    update();
  };
  $('#export-csv').onclick = () => exportCSV(filtered);
  update();
}

function exportCSV(rows) {
  const cols = ['id', 'ts', 'key_name', 'model', 'channel', 'status', 'stream', 'prompt_tokens', 'completion_tokens', 'latency_ms', 'cost_usd', 'usage_estimated'];
  QuasarUI.downloadCsv('quasar-requests.csv', [cols, ...rows.map(r => cols.map(c => r[c]))]);
  showToast('CSV экспортирован');
}
