let renderVersion = 0;
const VALID_GOALS = ['agent', 'service', 'bot', 'explore'];
const normalizeGoal = value => QuasarUI.normalizeGoal(value);
const initParams = new URLSearchParams(location.search);
const requestedModel = initParams.get('model') || '';
const rawGoal = initParams.get('goal') || '';
const requestedGoal = normalizeGoal(rawGoal);

const $ = s => document.querySelector(s), root = $('#app'), modal = $('#modal');
let csrf = '', me = null, page = 'overview', models = [], prefix = '/v1', testKey = '', testModel = '', conversation = [], busy = false, options = {}, days = 7, preferences = { model: '', maxTokens: 512, temperature: 0.7 };
let goalSeeded = false, playgroundDraft = null, activeQuestTab = 'opencode', lastQuestSample = null, toastTimer = null;

const GOAL_LIST = [
  {
    "id": "agent",
    "label": "AI-агент / harness",
    "defaultPrompt": "Разбей задачу «добавить авторизацию в сервис» на 3 коротких шага для программного агента.",
    "modelPatterns": [],
    "chips": [
      {
        "label": "План задачи",
        "prompt": "Разбей задачу «добавить авторизацию в сервис» на 3 коротких шага для программного агента."
      },
      {
        "label": "Проверка кода",
        "prompt": "Назови 3 проверки, которые агент должен выполнить перед изменением API-обработчика."
      },
      {
        "label": "Контекст агента",
        "prompt": "Составь короткую инструкцию агенту: сначала изучить проект, затем внести минимальное изменение и проверить результат."
      }
    ]
  },
  {
    "id": "service",
    "label": "Сервис / бэкенд",
    "defaultPrompt": "Классифицируй обращение «Не могу войти в аккаунт» и верни JSON с полями category и priority.",
    "modelPatterns": [],
    "chips": [
      {
        "label": "Классификация JSON",
        "prompt": "Классифицируй обращение «Не могу войти в аккаунт» и верни JSON с полями category и priority."
      },
      {
        "label": "Извлечение данных",
        "prompt": "Извлеки название товара и количество из текста «Нужно 3 внешних диска». Верни короткий JSON."
      },
      {
        "label": "Краткое резюме",
        "prompt": "Сократи до одного предложения: Пользователь зарегистрировался, создал проект и отправил первый запрос к API."
      }
    ]
  },
  {
    "id": "bot",
    "label": "Бот",
    "defaultPrompt": "Ответь пользователю бота в 2 предложениях: как сбросить настройки и начать заново?",
    "modelPatterns": [],
    "chips": [
      {
        "label": "Ответ бота",
        "prompt": "Ответь пользователю бота в 2 предложениях: как сбросить настройки и начать заново?"
      },
      {
        "label": "Команда помощи",
        "prompt": "Напиши короткий текст команды /help для бота поддержки."
      }
    ]
  },
  {
    "id": "explore",
    "label": "Проверить API",
    "defaultPrompt": "Ответь коротко: подключение к модели работает.",
    "modelPatterns": [],
    "chips": [
      {
        "label": "Первый ответ",
        "prompt": "Ответь коротко: подключение к модели работает."
      },
      {
        "label": "Проверка формата",
        "prompt": "Верни JSON с одним полем status и значением ok."
      }
    ]
  }
];

const QUEST_TABS = [
  ['opencode', 'OpenCode 2'],
  ['opencodeV1', 'OpenCode 1'],
  ['aiPrompt', 'Промпт для ИИ'],
  ['env', '.env'],
  ['python', 'Python'],
  ['javascript', 'JavaScript'],
  ['curl', 'cURL']
];

const esc = x => String(x ?? '-').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = x => Number(x || 0).toLocaleString(window.QuasarI18n.locale());

function getGoal() {
  if (!me) return requestedGoal;
  try {
    const stored = localStorage.getItem('quasar-goal-' + me.id) || '';
    return normalizeGoal(stored);
  } catch {
    return '';
  }
}

function setGoal(goal) {
  const next = normalizeGoal(goal);
  if (next === 'agent') activeQuestTab = 'opencode';
  if (next === 'service') activeQuestTab = 'python';
  if (!me) return;
  try {
    if (next) localStorage.setItem('quasar-goal-' + me.id, next);
    else localStorage.removeItem('quasar-goal-' + me.id);
  } catch {}
}

function goalConfig(goal = getGoal()) {
  return GOAL_LIST.find(g => g.id === goal) || null;
}

function pickModelForGoal(goal = getGoal()) {
  const cfg = goalConfig(goal);
  if (cfg) {
    for (const re of cfg.modelPatterns) {
      const match = models.find(m => re.test(m.id));
      if (match) return match.id;
    }
  }
  return models[0]?.id || '';
}

async function api(url, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: {
      ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      'X-Quasar-Client': '1',
      'X-CSRF-Token': csrf,
      ...opts.headers
    }
  });
  let d;
  try { d = await r.json(); } catch { throw Error('Некорректный ответ сервера'); }
  if (!r.ok) {
    const e = Error(d.error?.message || `Ошибка ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return d;
}

function toast(t) {
  clearTimeout(toastTimer);
  $('#toast').textContent = t;
  $('#toast').style.display = 'block';
  toastTimer = setTimeout(() => { $('#toast').style.display = 'none'; }, 3500);
}

function dialog(html) {
  $('#modal-content').innerHTML = html;
  const title = modal.querySelector('h2');
  if (title) {
    title.id = 'dialog-title';
    modal.setAttribute('aria-labelledby', title.id);
  }
  if (!modal.open) modal.showModal();
  (modal.querySelector('input:not([type=checkbox]),select,textarea') || modal.querySelector('[data-close]'))?.focus();
  modal.querySelector('[data-close]')?.addEventListener('click', () => modal.close());
}

function quotaRequestPanel(requests = []) {
  const pending = requests.find(request => request.status === 'pending');
  const statuses = {pending:'На рассмотрении',resolved:'Рассмотрена',declined:'Отклонена'};
  return `<section class="panel quota-request-panel" aria-labelledby="quota-request-title"><h2 id="quota-request-title">Нужны ещё токены?</h2><p>Расскажите о своей задаче и нужной квоте. Заявка появится в панели администратора. Отправка заявки не начисляет токены автоматически.</p>${pending ? `<div class="notice" role="status"><strong>Заявка на рассмотрении</strong><p>${num(pending.requestedTokens)} ${QuasarI18n.t('токенов запрошено')}. ${QuasarI18n.t('Статус обновится после решения администратора. Нажмите «Обновить», чтобы проверить его.')}</p></div>` : `<form class="form" id="quota-request-form"><label>Сколько токенов нужно<input name="requestedTokens" type="number" min="1" max="1000000000" step="1" required value="100000"></label><label>Для какой задачи<textarea name="message" rows="3" maxlength="1000" placeholder="Например: тестирую агента для своего проекта. Не указывайте пароли и API-ключи."></textarea></label><p class="inline-error" id="quota-request-error" role="alert"></p><button class="btn" type="submit">Запросить квоту</button></form>`}${requests.length ? `<details class="quota-request-history"><summary>История заявок</summary>${table(['Дата','Запрошено токенов','Статус'],requests.map(request=>`<tr><td>${esc(new Date(request.createdAt).toLocaleString(QuasarI18n.locale()))}</td><td>${num(request.requestedTokens)}</td><td>${esc(QuasarI18n.t(statuses[request.status] || request.status))}</td></tr>`))}</details>` : ''}</section>`;
}

function table(headers, rows) {
  return `<div class="table-wrap"><table><thead><tr>${headers.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.join('') : `<tr><td class="empty" colspan="${headers.length}">Пока нет данных</td></tr>`}</tbody></table></div>`;
}

function auth(register = false) {
  document.body.classList.add('auth-mode');
  if (modal.open) modal.close();
  const authUrl = new URL('/app', location.origin);
  if (register) authUrl.searchParams.set('register', '1');
  if (initParams.get('help') === 'access') authUrl.searchParams.set('help', 'access');
  if (requestedModel) authUrl.searchParams.set('model', requestedModel);
  if (requestedGoal) authUrl.searchParams.set('goal', requestedGoal);
  history.replaceState(null, '', authUrl.pathname + authUrl.search);

  root.innerHTML = `<div class="auth-layout"><div class="auth-story"><a class="brand" href="/"><img src="/logo.svg" alt="" width="38" height="38">Quasar<span>API</span></a><h2>Для агентов.<br>Для ваших сервисов.</h2><p>Создайте ключ для своего агента или сервиса. Проверьте модель в кабинете и возьмите конфигурацию для вашего стека.</p><ul><li>Один API для OpenCode, harness и бэкенда</li><li>Стартовые токены сразу после регистрации — без карты</li><li>Проверка модели и история запросов в кабинете</li></ul><a class="auth-home" href="/models">Модели и цены</a></div><section class="auth-card" aria-labelledby="auth-title"><h1 id="auth-title">${register ? 'Создать аккаунт' : 'Добро пожаловать'}</h1><p>${register ? `Стартовая квота — ${num(options.signupTokens)} токенов на аккаунт.` : 'Войдите, чтобы управлять своими API-ключами.'}</p><form class="form" id="authform"><label>Email<input type="email" name="email" autocomplete="email" placeholder="you@project.dev" required maxlength="254"></label><label>Пароль<span class="password-wrap"><input type="password" name="password" autocomplete="${register ? 'new-password' : 'current-password'}" minlength="8" maxlength="128" required><button type="button" class="password-toggle" aria-label="Показать пароль" aria-pressed="false">${QuasarUI.icon('eye')}</button></span></label><p class="password-help">${register ? 'Не менее 8 символов. Сохраните пароль в надёжном месте.' : ''}</p><p class="inline-error" id="autherror" role="alert"></p><button class="btn">${register ? 'Зарегистрироваться' : 'Войти'}</button></form><button class="subtle" id="authswitch">${register ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться'}</button><p><a class="auth-home" href="/">На главную</a></p>${options.google ? '<p><a class="outline" href="/auth/google/start">Войти через Google</a></p>' : ''}</section></div>`;

  const help = document.createElement('details');
  help.className = 'access-help';
  help.open = initParams.get('help') === 'access';
  help.innerHTML = `<summary>Не удаётся войти?</summary><p>Проверьте сохранённый пароль в браузере или менеджере паролей. Если к аккаунту привязан Google, используйте вход через Google.</p><p>Если доступ восстановить не удалось, оставьте обращение администратору. Это не сброс пароля: доступ восстановят только после проверки владельца.</p><form class="form" id="access-help-form"><label>Email аккаунта<input name="email" type="email" autocomplete="email" required maxlength="254"></label><label>Что произошло<textarea name="message" required minlength="10" maxlength="1000" rows="3" placeholder="Опишите проблему. Не указывайте пароли и API-ключи."></textarea></label><p class="inline-error" id="access-help-error" role="alert"></p><p id="access-help-status" role="status"></p><button class="outline" type="submit">Отправить обращение</button></form>`;
  $('#authswitch').before(help);
  $('#access-help-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button');
    button.disabled = true;
    $('#access-help-error').textContent = '';
    $('#access-help-status').textContent = QuasarI18n.t('Отправляем обращение…');
    try {
      await api('/auth/access-help', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      $('#access-help-status').textContent = QuasarI18n.t('Обращение сохранено для администратора. Указанный email используется для связи и проверки владельца.');
      button.textContent = QuasarI18n.t('Обращение отправлено');
    } catch (error) {
      $('#access-help-status').textContent = '';
      $('#access-help-error').textContent = error.message;
      button.disabled = false;
    }
  };

  const pwdInput = $('#authform [name=password]');
  const pwdToggle = $('#authform .password-toggle');
  if (pwdInput && pwdToggle) {
    pwdToggle.onclick = () => {
      const show = pwdInput.type === 'password';
      pwdInput.type = show ? 'text' : 'password';
      pwdToggle.setAttribute('aria-pressed', String(show));
      pwdToggle.setAttribute('aria-label', QuasarI18n.t(show ? 'Скрыть пароль' : 'Показать пароль'));
      pwdToggle.innerHTML = QuasarUI.icon(show ? 'eyeOff' : 'eye');
    };
  }

  $('#authswitch').onclick = () => {
    const email = $('#authform [name=email]').value;
    auth(!register);
    $('#authform [name=email]').value = email;
    $('#authform [name=password]').focus();
  };

  $('#authform').onsubmit = async e => {
    e.preventDefault();
    const button = e.target.querySelector('button[type=submit], button:not(.password-toggle)');
    button.disabled = true;
    const f = new FormData(e.target);
    try {
      const d = await api(register ? '/auth/register' : '/auth/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(f)) });
      csrf = d.csrf;
      me = d.user;
      document.body.classList.remove('auth-mode');
      history.replaceState(null, '', '/app' + (requestedModel ? '?model=' + encodeURIComponent(requestedModel) : '') + (register ? '#keys' : '#' + page));
      modal.close();
      if (register) page = 'keys';
      await load();
      if (register && me?.role === 'user' && models.length) await createKey();
    } catch (err) {
      if ($('#autherror')) $('#autherror').textContent = err.message;
      button.disabled = false;
    }
  };
}

modal.addEventListener('cancel', e => { if (!me) e.preventDefault(); });

async function load() {
  try {
    const d = await api('/auth/session');
    document.body.classList.remove('auth-mode');
    if (d.user.role !== 'user') {
      root.innerHTML = '<div class="panel"><h1>Администратор</h1><p>Для управления сервисом откройте <a href="/console">админку</a>.</p></div>';
      csrf = d.csrf;
      me = d.user;
      $('#logout').hidden = false;
      return;
    }
    csrf = d.csrf;
    me = d.user;
    if (requestedGoal && !goalSeeded) {
      setGoal(requestedGoal);
      goalSeeded = true;
    }
    models = (await api('/account/models')).data;
    $('#identity').textContent = me.email;
    $('#identity').dataset.noI18n = '';
    $('#logout').hidden = false;
    $('#googleLink').hidden = !options.google || me.googleLinked;
    await render();
  } catch (e) {
    if (e.status === 401) {
      me = null;
      auth(new URLSearchParams(location.search).get('register') === '1');
    } else {
      root.innerHTML = `<div class="error-box" role="alert">${esc(e.message)}</div>`;
    }
  }
}

const titles = {
  tokens: ['Токены и квоты', 'Один запас токенов для всех ваших приложений.'],
  settings: ['Конфигурация', 'Параметры подключения и настройки проверки моделей.'],
  overview: ['Обзор', 'Ваши модели, ключи и общий запас токенов.'],
  keys: ['Мои API-ключи', 'Создавайте ключи для своих приложений.'],
  models: ['Модели', 'Доступные модели из общего пула провайдеров.'],
  usage: ['История запросов', 'Последние 100 записей ваших ключей.'],
  playground: ['Проверить модель', 'Проверьте API-ключ перед подключением к приложению.']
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

function startHidden() {
  try { return localStorage.getItem('quasar-onboarding-' + me.id) === 'hidden'; } catch { return false; }
}

function onboardingPanel(progress) {
  if (startHidden()) return '';
  const state = !progress.activeKeys ? 'key' : !progress.hasSuccessfulRequest ? 'request' : 'complete';
  const currentGoal = getGoal();
  const activeGoalCfg = goalConfig(currentGoal);
  const goalDone = Boolean(activeGoalCfg);
  const accountDone = Boolean(progress.accountCreated);
  const keyDone = progress.activeKeys > 0;
  const reqDone = Boolean(progress.hasSuccessfulRequest);
  const doneCount = [goalDone, accountDone, keyDone, reqDone].filter(Boolean).length;
  const pct = Math.round((doneCount / 4) * 100);
  const nextStep = !keyDone ? 'key' : !reqDone ? 'request' : 'complete';
  const quotaBadge = me.quota > 0 ? `+${num(me.quota)}` : 'OK';

  const rows = [
    {
      num: '01',
      done: goalDone,
      current: !goalDone && nextStep === 'key' && false,
      title: goalDone ? `Задача: ${activeGoalCfg.label}` : 'Выбери, что собираешь',
      desc: goalDone ? 'Стартовые подсказки подстроены под ваш сценарий. Модель выбираете вы.' : 'Выберите агентный сценарий или сервис: стартовые примеры подстроятся под задачу.',
      meta: goalDone ? 'Выбрано' : '1 клик',
      extra: `<div class="quest-goal-chips" role="group" aria-label="Что собираешь?">${GOAL_LIST.map(g => `<button type="button" class="goal-chip ${currentGoal === g.id ? 'is-active' : ''}" data-goal="${g.id}" aria-pressed="${currentGoal === g.id}">${g.label}</button>`).join('')}</div>`,
      action: ''
    },
    {
      num: '02',
      done: accountDone,
      current: false,
      title: 'Аккаунт и стартовый баланс',
      desc: me.quota > 0 ? 'Стартовые токены уже на балансе — можно проверять модели без карты.' : 'Рабочий кабинет открыт и готов к выпуску ключей.',
      meta: quotaBadge,
      extra: '',
      action: ''
    },
    {
      num: '03',
      done: keyDone,
      current: nextStep === 'key',
      title: keyDone ? 'API-ключ выпущен' : 'Выпусти первый API-ключ',
      desc: keyDone ? 'Ключ готов для проверки в браузере и подключения к проекту.' : 'Отметь нужные модели и забери ключ — он сам подставится в проверку.',
      meta: keyDone ? 'Готово' : 'Следующий шаг',
      extra: '',
      action: keyDone
        ? `<button type="button" class="outline quest-row-btn" data-quest-action="keys">Мои ключи</button>`
        : `<button type="button" class="btn quest-row-btn" id="onboarding-next" data-step="key">Создать ключ${QuasarUI.icon('arrow')}</button>`
    },
    {
      num: '04',
      done: reqDone,
      current: nextStep === 'request',
      title: reqDone ? 'Первый ответ получен' : 'Отправь первый запрос в браузере',
      desc: reqDone ? 'Сервер подтвердил успешный ответ — можно копировать .env и промпт в код.' : 'Нажми на идею промпта, получи ответ модели и забери готовый конфиг.',
      meta: reqDone ? 'Готово' : 'Финал',
      extra: '',
      action: reqDone
        ? `<button type="button" class="outline quest-row-btn" data-quest-action="playground">Открыть тест</button>`
        : `<button type="button" class="${nextStep === 'request' ? 'btn' : 'outline'} quest-row-btn" ${nextStep === 'request' ? 'id="onboarding-next" data-step="request"' : 'data-quest-action="playground"'}>Проверить модель${QuasarUI.icon('arrow')}</button>`
    }
  ];

  return `<section class="panel onboarding" aria-labelledby="onboarding-title">
    <div class="panel-head">
      <div class="onboarding-head-copy">
        <div class="onboarding-title-row">
          <span class="badge ${state === 'complete' ? 'ok' : 'is-step'}" data-no-i18n>${doneCount} / 4</span>
          <h2 id="onboarding-title">${reqDone ? 'Стартовый чеклист выполнен' : 'Трек первого запуска'}</h2>
        </div>
        <p>${reqDone ? 'Подключение проверено. Возьмите конфигурацию агента или пример для сервиса.' : 'Пройди по списку сверху вниз — от выбора задачи до рабочего ответа модели.'}</p>
        <div class="meter onboarding-meter" aria-hidden="true"><div class="meter-fill" style="width:${pct}%"></div></div>
      </div>
      <button type="button" class="subtle" id="hide-start">Скрыть подсказки</button>
    </div>
    <ol class="quest-todo">
      ${rows.map(r => `<li class="quest-item${r.done ? ' is-done' : ''}${r.current ? ' is-current' : ''}" ${r.current ? 'aria-current="step"' : ''}>
        <div class="quest-rail" aria-hidden="true">
          <span class="quest-node">${r.done ? QuasarUI.icon('check') : r.num}</span>
        </div>
        <div class="quest-main">
          <div class="quest-row-top">
            <span class="quest-title">${r.title}</span>
            <span class="quest-meta mono" data-no-i18n>${esc(QuasarI18n.t(r.meta))}</span>
          </div>
          <p class="quest-desc">${r.desc}</p>
          ${r.extra}
        </div>
        ${r.action ? `<div class="quest-side">${r.action}</div>` : ''}
      </li>`).join('')}
    </ol>
    <div class="onboarding-foot">
      <a class="auth-home" href="/docs">Открыть документацию</a>
      ${!models.length ? '<span class="muted">Доступных моделей пока нет. Каталог подключает администратор.</span>' : ''}
      ${me.remaining <= 0 ? '<span class="muted">Квота исчерпана. Откройте раздел «Токены и квоты» перед отправкой запроса.</span>' : ''}
    </div>
  </section>`;
}

function bindOnboarding() {
  const restore = $('#show-start');
  if (restore) restore.onclick = () => {
    try { localStorage.removeItem('quasar-onboarding-' + me.id); } catch {}
    render();
  };
  const hide = $('#hide-start');
  if (hide) hide.onclick = () => {
    try { localStorage.setItem('quasar-onboarding-' + me.id, 'hidden'); } catch {}
    hide.closest('.onboarding')?.remove();
    if (restore) restore.hidden = false;
  };
  const next = $('#onboarding-next');
  if (next) next.onclick = () => next.dataset.step === 'key' ? createKey() : navigate(next.dataset.step === 'request' ? 'playground' : 'keys');
  document.querySelectorAll('[data-quest-action]').forEach(btn => {
    btn.onclick = () => navigate(btn.dataset.questAction);
  });

  document.querySelectorAll('.goal-chip').forEach(btn => {
    btn.onclick = () => {
      const g = btn.dataset.goal;
      const nextGoal = getGoal() === g ? '' : g;
      setGoal(nextGoal);
      const cfg = goalConfig(nextGoal);
      if (cfg) {
        if (!requestedModel) testModel = pickModelForGoal(nextGoal);
        playgroundDraft = window.QuasarI18n.t(cfg.defaultPrompt);
        toast(QuasarI18n.t('Промпт и модель под задачу выбраны'));
      } else {
        playgroundDraft = null;
      }
      render();
    };
  });
}

function connectionHelp(status) {
  return ({
    401: 'Проверьте ключ: он мог быть скопирован не полностью или отозван. При необходимости создайте новый.',
    402: 'Недостаточно квоты. Уменьшите максимум токенов ответа или проверьте раздел «Токены и квоты».',
    403: 'Эта модель не разрешена для ключа. Выберите разрешённую модель или создайте ключ с нужным доступом.',
    404: 'Модель или доступный маршрут не найдены. Проверьте каталог моделей.',
    429: 'Слишком много запросов. Подождите и повторите отправку вручную.'
  })[status] || (status >= 500
    ? 'Провайдер временно не ответил. Проверьте историю запросов перед повторной отправкой.'
    : 'Проверьте соединение и параметры запроса. Введённое сообщение сохранено.');
}

const emptyChat = () => `<div class="chat-empty">${QuasarUI.icon('playground')}<h2>${testKey ? 'Ключ подключён' : 'Проверьте подключение'}</h2><p>${testKey ? 'Ключ подключён — выберите идею ниже или напишите своё сообщение' : 'Введите ключ и отправьте короткое сообщение. Запрос использует общую квоту аккаунта.'}</p></div>`;

function heading(action = '') {
  const [title, sub] = titles[page];
  return `<div class="title-row"><div><h1>${title}</h1><p>${sub}</p></div>${action}</div>`;
}

async function render() {
  const version = ++renderVersion;
  if (!me) return auth();
  if (me.role !== 'user') return load();
  $('#crumb').textContent = titles[page][0];
  document.querySelectorAll('nav button').forEach(b => {
    b.classList.toggle('active', b.dataset.page === page);
    if (b.dataset.page === page) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (version !== renderVersion) return;
  root.innerHTML = heading() + '<div class="panel empty">Загрузка…</div>';

  try {
    if (page === 'overview') {
      const [u, k, a, progress] = await Promise.all([
        api('/account/me'),
        api('/account/keys'),
        api('/account/analytics?days=' + days),
        api('/account/onboarding')
      ]);
      me = u;
      if (version !== renderVersion) return;
      const activeCount = k.keys.filter(x => !x.disabled).length;
      const onboardingMarkup = onboardingPanel(progress);
      root.innerHTML = heading(`<div class="row overview-actions"><button class="outline" id="show-start" ${onboardingMarkup ? 'hidden' : ''}>Начало работы</button><select id="period" class="period-select outline" aria-label="Период аналитики"><option value="1">24 часа</option><option value="7">7 дней</option><option value="30">30 дней</option></select></div>`)
        + onboardingMarkup
        + `<div class="stats"><div class="stat yellow"><small>ДОСТУПНО ТОКЕНОВ</small><strong>${num(me.remaining)}</strong><span>Из ${num(me.quota)} · ${num(me.reserved)} в резерве</span></div><div class="stat green"><small>ЗАПРОСЫ К ПРОВАЙДЕРАМ</small><strong>${num(a.requests)}</strong><span>${num(a.errors)} ошибок за период</span></div><div class="stat teal"><small>ТОКЕНЫ ЗА ПЕРИОД</small><strong>${num(a.promptTokens + a.completionTokens)}</strong><span>${num(a.promptTokens)} вход · ${num(a.completionTokens)} выход</span></div><div class="stat pink"><small>ОЦЕНКА СТОИМОСТИ</small><strong>${QuasarUI.formatUsd(a.costUsd, QuasarI18n.locale())}</strong><span>По заданным ценам моделей</span></div></div><div class="analytics-grid"><div class="panel"><div class="panel-head"><div><h2>Активность API</h2><p>Запросы по дням · UTC · включая резервные попытки</p></div></div>${activityChart(a.daily, days)}</div><div class="panel"><h2>Ваше подключение</h2><p>${num(activeCount)} ${QuasarUI.pluralRu(activeCount, 'активный ключ', 'активных ключа', 'активных ключей')} · ${num(models.length)} ${QuasarUI.pluralRu(models.length, 'модель', 'модели', 'моделей')}</p><p class="mono" data-no-i18n>${esc(location.origin + prefix)}</p><button class="btn" id="newkey">Создать API-ключ</button><p>Ключи используют общую квоту. Данные обновляются по завершении запросов.</p></div></div><div class="panel"><div class="panel-head"><h2>Использование моделей</h2><span class="muted">Средняя задержка: ${num(Math.round(a.avgLatency))} мс</span></div>${table(['Модель', 'Запросы', 'Вход / выход', 'Стоимость, USD'], a.byModel.map(m => `<tr><td class="mono" data-no-i18n>${esc(m.model)}</td><td>${num(m.requests)}</td><td>${num(m.promptTokens)} / ${num(m.completionTokens)}</td><td>${QuasarUI.formatUsd(m.costUsd, QuasarI18n.locale())}</td></tr>`))}</div><div class="panel"><h2>Активность по ключам</h2>${table(['Ключ', 'Запросы', 'Токены'], a.byKey.map(row => `<tr><td data-no-i18n>${esc(row.key_name)}</td><td>${num(row.requests)}</td><td>${num(row.tokens)}</td></tr>`))}</div>`;
      $('#period').value = days;
      $('#period').onchange = e => { days = Number(e.target.value); render(); };
      $('#newkey').onclick = createKey;
      bindOnboarding();
    }

    if (page === 'tokens') {
      const [u, log, quotaRequests] = await Promise.all([api('/account/me'), api('/account/quota-log'), api('/account/quota-requests')]);
      me = u;
      const used = Math.min(100, u.quota ? 100 * (u.spent + u.reserved) / u.quota : 100);
      const reasons = {
        signup: 'Стартовая квота',
        request_usage: 'Использование API',
        admin_adjustment: 'Изменение администратором',
        interrupted_request_estimate: 'Оценка прерванного запроса'
      };
      if (version !== renderVersion) return;
      root.innerHTML = heading() + `<div class="panel"><div class="panel-head"><h2>${num(u.remaining)} токенов доступно</h2><span class="badge">Общая квота: ${num(u.quota)}</span></div><div class="quota-track"><div style="width:${used}%"></div></div><p>Использовано ${num(u.spent)} · зарезервировано ${num(u.reserved)}. Новый API-ключ не увеличивает квоту.</p><p>Стартовая квота доступна сразу после регистрации. Создавайте ключи и используйте доступные модели самостоятельно. Для дополнительной квоты отправьте заявку ниже. Администратор рассмотрит её вручную; онлайн-оплата пока не подключена.</p></div><div class="panel"><h2>Движение токенов</h2>${table(['Время', 'Операция', 'Изменение'], log.map(r => `<tr><td>${new Date(r.ts).toLocaleString(window.QuasarI18n.locale())}</td><td>${esc(reasons[r.reason] || r.reason)}</td><td>${r.delta > 0 ? '+' : ''}${num(r.delta)}</td></tr>`))}</div>`;
      root.querySelector('.panel').insertAdjacentHTML('afterend', quotaRequestPanel(quotaRequests.requests));
      const requestForm = $('#quota-request-form');
      if (requestForm) requestForm.onsubmit = async event => {
        event.preventDefault();
        const form = event.currentTarget, button = form.querySelector('button');
        button.disabled = true;
        $('#quota-request-error').textContent = '';
        button.textContent = QuasarI18n.t('Отправляем заявку…');
        const data = new FormData(form);
        try {
          await api('/account/quota-requests', {method:'POST', body:JSON.stringify({requestedTokens:Number(data.get('requestedTokens')),message:data.get('message')})});
          toast('Заявка отправлена администратору');
          await render();
        } catch (error) {
          $('#quota-request-error').textContent = error.message;
          button.disabled = false;
          button.textContent = QuasarI18n.t('Запросить квоту');
        }
      };

    }

    if (page === 'settings') {
      preferences = await api('/account/config');
      if (version !== renderVersion) return;
      root.innerHTML = heading() + `<div class="panel"><h2>Подключение API</h2><p>Base URL</p><pre class="snippet" data-no-i18n>${esc(location.origin + prefix)}</pre><p>Авторизация: <code data-no-i18n>Authorization: Bearer YOUR_QUASAR_KEY</code></p><p>Ключ выбирает разрешённые модели; параметры model, max_tokens и temperature передаются в каждом запросе.</p><a class="outline" href="/docs" target="_blank" rel="noopener">Документация</a></div><div class="panel"><h2>Параметры проверки моделей</h2><p>Эти настройки применяются к инструменту проверки в вашем кабинете.</p><form class="form" id="preferences"><label>Модель по умолчанию<select name="model"><option value="">Выбирать вручную</option>${models.map(m => `<option value="${esc(m.id)}" data-no-i18n>${esc(m.id)}</option>`).join('')}</select></label><label>Максимальная длина ответа<input name="maxTokens" type="number" min="1" max="8192" value="${preferences.maxTokens}" required></label><label>Температура<input name="temperature" type="number" min="0" max="2" step="0.1" value="${preferences.temperature}" required></label><button class="btn">Сохранить</button></form></div>`;
      $('#preferences').elements.model.value = preferences.model;
      $('#preferences').onsubmit = async e => {
        e.preventDefault();
        const f = new FormData(e.target);
        try {
          await api('/account/config', { method: 'PUT', body: JSON.stringify({ model: f.get('model'), maxTokens: Number(f.get('maxTokens')), temperature: Number(f.get('temperature')) }) });
          toast('Настройки сохранены');
        } catch (err) { toast(err.message); }
      };
    }

    if (page === 'keys') {
      const k = (await api('/account/keys')).keys;
      if (version !== renderVersion) return;
      root.innerHTML = heading(`<button class="btn btn-icon" id="newkey">${QuasarUI.icon('plus')}<span>Создать ключ</span></button>`) + `<div class="panel">${table(['Название', 'Ключ', 'Модели', 'Статус', 'Действие'], k.map(x => `<tr><td data-no-i18n>${esc(x.name)}</td><td class="mono" data-no-i18n>${esc(x.prefix)}</td><td data-no-i18n>${x.models.map(esc).join(', ')}</td><td>${x.disabled ? 'Отозван' : 'Активен'}</td><td>${x.disabled ? '' : `<button class="outline danger revoke" data-id="${esc(x.id)}">Отозвать</button>`}</td></tr>`))}</div>`;
      $('#newkey').onclick = createKey;
      document.querySelectorAll('.revoke').forEach(b => b.onclick = () => {
        dialog(`<h2>Отозвать ключ?</h2><p>Приложения с этим ключом перестанут работать.</p><div class="actions"><button class="outline" data-close>Отмена</button><button class="btn danger" id="revoke-confirm">Отозвать</button></div>`);
        $('#revoke-confirm').onclick = async () => {
          try {
            await api('/account/keys/' + encodeURIComponent(b.dataset.id), { method: 'DELETE' });
            modal.close();
            render();
          } catch (err) { toast(err.message); }
        };
      });
    }

    if (page === 'models') {
      models = (await api('/account/models')).data;
      if (version !== renderVersion) return;
      root.innerHTML = heading() + `<div class="toolrow"><input type="search" id="model-search" placeholder="Поиск по названию" aria-label="Поиск модели"><select id="model-provider" aria-label="Провайдер"><option value="">Все провайдеры</option>${[...new Set(models.map(m => m.provider))].map(p => `<option data-no-i18n>${esc(p)}</option>`).join('')}</select></div><div class="panel" id="model-table"></div>`;
      const filter = () => {
        $('#model-table').innerHTML = table(['Модель', 'Провайдер', 'Вход / 1M', 'Выход / 1M'], models
          .filter(m => m.id.toLowerCase().includes($('#model-search').value.toLowerCase()) && (!$('#model-provider').value || m.provider === $('#model-provider').value))
          .map(m => `<tr><td class="mono" data-no-i18n>${esc(m.id)}</td><td data-no-i18n>${esc(m.provider)}</td><td>${QuasarUI.validRate(m.pricing?.prompt) ? esc(QuasarUI.formatUsd(m.pricing.prompt, window.QuasarI18n.locale())) : 'Не указана'}</td><td>${QuasarUI.validRate(m.pricing?.completion) ? esc(QuasarUI.formatUsd(m.pricing.completion, window.QuasarI18n.locale())) : 'Не указана'}</td></tr>`));
      };
      $('#model-search').oninput = filter;
      $('#model-provider').onchange = filter;
      filter();
    }

    if (page === 'usage') {
      const rows = await api('/account/usage');
      if (version !== renderVersion) return;
      renderUsage(rows);
    }

    if (page === 'playground') {
      preferences = await api('/account/config');
      if (version !== renderVersion) return;
      const goal = getGoal();
      const cfg = goalConfig(goal) || GOAL_LIST[3];
      const goalChips = cfg.chips;
      const defaultPromptText = playgroundDraft !== null ? playgroundDraft : (goal ? window.QuasarI18n.t(cfg.defaultPrompt) : '');

      root.innerHTML = heading() + `<div class="panel playground-panel"><div class="connection-tip" id="connection-tip" ${testKey ? 'hidden' : ''}><p>Полное значение ключа показывается только при выпуске. Если вы его не сохранили, создайте новый ключ.</p><button class="outline" type="button" id="test-new-key">Создать новый ключ</button></div><form class="form" id="chat"><div class="playground-bar"><div class="playground-field"><div class="playground-label-row"><label for="testkey">Ваш API-ключ</label><button type="button" class="subtle playground-new-key" id="test-new-key-inline">Новый ключ</button></div><input id="testkey" type="password" placeholder="sk-qua-..." value="${esc(testKey)}" autocomplete="off" data-no-i18n required></div><label>Модель<select id="testmodel" required>${models.map(m => `<option value="${esc(m.id)}" data-no-i18n>${esc(m.id)}</option>`).join('')}</select></label><label>Максимум токенов<input id="test-limit" type="number" min="1" max="8192" step="1" value="${Math.min(preferences.maxTokens, 128)}" required></label></div><div class="chat-messages" id="chat-messages" role="log" aria-label="Диалог" aria-live="polite"></div><div class="prompt-chips-wrap"><div class="prompt-chips" role="group" aria-label="Быстрые идеи для запроса">${goalChips.map(c => `<button type="button" class="prompt-chip" data-prompt="${esc(c.prompt)}">${c.label}</button>`).join('')}</div></div><label>Сообщение<textarea id="prompt" required maxlength="20000" placeholder="Привет! Кратко представься.">${esc(defaultPromptText)}</textarea></label><p class="inline-error" id="test-error" role="alert"></p><div class="row"><button class="btn" id="send" ${busy ? 'disabled' : ''}>Отправить</button><button class="outline" type="button" id="clear-chat">Новый диалог</button></div><p class="muted test-cost-note">Запрос отправится только после нажатия «Отправить». Входные и выходные токены учитываются в общей квоте.</p></form></div><div id="quest-complete-slot"></div>`;

      const initialModel = [testModel, requestedModel, preferences.model, pickModelForGoal(goal), models[0]?.id].find(id => models.some(m => m.id === id)) || '';
      $('#testmodel').value = initialModel;

      const box = $('#chat-messages');
      const syncEmptyAndTip = () => {
        const tip = $('#connection-tip');
        if (tip) tip.hidden = Boolean(testKey);
        if (!conversation.length) box.innerHTML = emptyChat();
      };
      const reset = () => {
        box.replaceChildren();
        if (!conversation.length) box.innerHTML = emptyChat();
        else conversation.forEach(m => message(box, m.role, m.content));
        $('#test-error').textContent = '';
        renderQuestComplete();
      };

      const renderQuestComplete = () => {
        const slot = $('#quest-complete-slot');
        if (!slot) return;
        if (!conversation.some(m => m.role === 'assistant')) {
          slot.replaceChildren();
          return;
        }
        const usedModel = lastQuestSample?.model || $('#testmodel')?.value || testModel || models[0]?.id || 'MODEL_ID';
        const usedPrompt = lastQuestSample?.prompt || cfg.defaultPrompt;
        const usedMaxTokens = lastQuestSample?.maxTokens || Math.min(preferences.maxTokens || 128, 128);
        const samples = QuasarUI.connectionSamples({
          baseUrl: location.origin + prefix,
          model: usedModel,
          prompt: usedPrompt,
          maxTokens: usedMaxTokens,
          key: testKey || 'YOUR_QUASAR_KEY'
        });

        slot.innerHTML = `<section class="panel quest-complete" role="status" aria-labelledby="quest-complete-title"><div class="quest-complete-head"><div class="quest-complete-badge" aria-hidden="true">${QuasarUI.icon('check')}</div><div><h2 id="quest-complete-title">Первый ответ получен — всё работает!</h2><p>Выберите формат и скопируйте готовый конфиг для вашего проекта.</p></div></div><div class="quest-tabs-bar"><div class="quest-tabs" role="group" aria-label="Формат подключения">${QUEST_TABS.map(([id, label]) => `<button type="button" class="quest-tab" data-quest-tab="${id}" aria-pressed="${activeQuestTab === id}">${label}</button>`).join('')}</div><button type="button" class="btn" id="copy-quest-code">Скопировать</button></div><pre class="snippet quest-snippet" id="quest-snippet" data-code-language="${activeQuestTab}" data-no-i18n>${esc(samples[activeQuestTab] || samples.aiPrompt)}</pre><div class="quest-complete-foot"><button type="button" class="outline" id="quest-overview">Вернуться в обзор</button><a class="auth-home" href="/docs">Открыть документацию</a></div></section>`;

        slot.querySelectorAll('.quest-tab').forEach(tab => {
          tab.onclick = () => {
            activeQuestTab = tab.dataset.questTab;
            slot.querySelectorAll('.quest-tab').forEach(t => t.setAttribute('aria-pressed', String(t.dataset.questTab === activeQuestTab)));
            const pre = $('#quest-snippet');
            if (pre) QuasarWidgets.setCode(pre,samples[activeQuestTab] || '',activeQuestTab);
          };
        });

        const copyBtn = $('#copy-quest-code');
        if (copyBtn) copyBtn.onclick = () => {
          const textToCopy = samples[activeQuestTab] || '';
          navigator.clipboard.writeText(textToCopy).then(() => {
            toast(QuasarI18n.t('Код скопирован'));
            copyBtn.textContent = QuasarI18n.t('Скопировано');
            setTimeout(() => { if ($('#copy-quest-code') === copyBtn) copyBtn.textContent = QuasarI18n.t('Скопировать'); }, 2000);
          }).catch(() => toast(QuasarI18n.t('Выделите и скопируйте код')));
        };

        const overviewBtn = $('#quest-overview');
        if (overviewBtn) overviewBtn.onclick = () => navigate('overview');
      };

      reset();

      $('#test-new-key').onclick = createKey;
      $('#test-new-key-inline').onclick = createKey;

      $('#testkey').addEventListener('input', () => {
        testKey = $('#testkey').value.trim();
        syncEmptyAndTip();
      });

      $('#prompt').addEventListener('input', () => {
        playgroundDraft = $('#prompt').value;
        document.querySelectorAll('.prompt-chip').forEach(chip => {
          chip.classList.toggle('is-active', QuasarI18n.t(chip.dataset.prompt) === playgroundDraft.trim());
        });
      });

      $('#prompt').addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          $('#chat').requestSubmit();
        }
      });

      document.querySelectorAll('.prompt-chip').forEach(chip => {
        chip.onclick = () => {
          const promptText = QuasarI18n.t(chip.dataset.prompt || '');
          const promptEl = $('#prompt');
          if (!promptEl) return;
          promptEl.value = promptText;
          playgroundDraft = promptText;
          document.querySelectorAll('.prompt-chip').forEach(c => c.classList.toggle('is-active', c === chip));
          promptEl.focus();
        };
      });

      $('#testmodel').onchange = () => {
        const nextModel = $('#testmodel').value;
        if (busy || nextModel === testModel) return;
        testModel = nextModel;
        conversation = [];
        lastQuestSample = null;
        reset();
      };

      $('#clear-chat').onclick = () => {
        if (!busy) {
          conversation = [];
          lastQuestSample = null;
          reset();
        }
      };

      $('#chat').onsubmit = async e => {
        e.preventDefault();
        if (busy) return;
        testKey = $('#testkey').value.trim();
        const text = $('#prompt').value.trim(), model = $('#testmodel').value, limit = Number($('#test-limit').value);
        if (!testKey || !text || !models.some(m => m.id === model) || !Number.isSafeInteger(limit) || limit < 1 || limit > 8192) {
          $('#test-error').textContent = QuasarI18n.t('Укажите ключ, доступную модель, сообщение и допустимый максимум токенов.');
          return;
        }
        busy = true;
        $('#send').textContent = QuasarI18n.t('Отправка…');
        for (const control of root.querySelectorAll('#chat input,#chat select,#chat textarea,#chat button,#test-new-key')) control.disabled = true;
        $('#test-error').textContent = '';
        testModel = model;
        const sent = message(box, 'user', text);
        const answer = message(box, 'assistant', QuasarI18n.t('Думаю…'));
        try {
          const next = [...conversation, { role: 'user', content: text }];
          const r = await fetch(prefix + '/chat/completions', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + testKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages: next, max_tokens: limit, temperature: preferences.temperature, stream: false })
          });
          let d;
          try { d = await r.json(); } catch {
            const invalid = Error('Сервер вернул некорректный ответ. Проверьте историю запросов.');
            invalid.status = r.status;
            throw invalid;
          }
          if (!r.ok) {
            const error = Error(d.error?.message || 'Ошибка запроса');
            error.status = r.status;
            throw error;
          }
          const content = d.choices?.[0]?.message?.content;
          if (typeof content !== 'string') throw Error('Ответ не содержит текста');
          QuasarWidgets.renderMessageCode(answer, content);
          conversation = [...next, { role: 'assistant', content }];
          lastQuestSample = { model, prompt: text, maxTokens: limit };
          playgroundDraft = '';
          if ($('#prompt')) $('#prompt').value = '';
          document.querySelectorAll('.prompt-chip').forEach(c => c.classList.remove('is-active'));
          renderQuestComplete();
          toast(QuasarI18n.t('Ответ получен. Первый запрос можно проверить в обзоре.'));
        } catch (error) {
          answer.parentElement.remove();
          sent.parentElement.remove();
          if (!box.children.length) box.innerHTML = emptyChat();
          if ($('#test-error')) {
            const title = ({
              401: 'Ключ не принят',
              402: 'Недостаточно квоты',
              403: 'Нет доступа к модели',
              404: 'Модель не найдена',
              429: 'Слишком много запросов'
            })[error.status] || (error.status >= 500 ? 'Сервис временно недоступен' : error.message);
            $('#test-error').textContent = QuasarI18n.t(title) + ' ' + QuasarI18n.t(connectionHelp(error.status));
          }
        } finally {
          busy = false;
          if ($('#send')) $('#send').textContent = QuasarI18n.t('Отправить');
          for (const control of root.querySelectorAll('#chat input,#chat select,#chat textarea,#chat button,#test-new-key')) control.disabled = false;
          box.scrollTop = box.scrollHeight;
        }
      };
    }
  } catch (e) {
    if (version !== renderVersion) return;
    root.innerHTML = heading() + `<div class="error-box" role="alert">${esc(e.message)}</div>`;
  }
}

function activityChart(daily, daysCount) {
  const map = new Map(daily.map(x => [x.day, x.requests]));
  const points = Array.from({ length: daysCount }, (_, i) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - daysCount + 1 + i);
    const day = d.toISOString().slice(0, 10);
    return { day, value: map.get(day) || 0 };
  });
  if (!points.some(p => p.value)) return '<div class="chart-empty">Пока нет запросов за выбранный период</div>';
  for (const row of daily) {
    if (!points.some(p => p.day === row.day)) points.push({ day: row.day, value: row.requests });
  }
  points.sort((a, b) => a.day.localeCompare(b.day));
  const count = points.length;
  const max = Math.max(...points.map(p => p.value), 1);
  const coords = points.map((p, i) => `${30 + i * 640 / Math.max(1, count - 1)},${190 - p.value / max * 160}`);
  return `<svg class="chart" viewBox="0 0 700 220" role="img" aria-label="Запросы по дням"><path d="M30 30H670M30 110H670M30 190H670" stroke="currentColor" opacity=".15" fill="none"/><path d="M${coords.join(' L')} L670 190 L30 190 Z" fill="currentColor" opacity=".1"/><polyline points="${coords.join(' ')}" fill="none" stroke="currentColor" stroke-width="3"/>${points.map((p, i) => `<circle cx="${30 + i * 640 / Math.max(1, count - 1)}" cy="${190 - p.value / max * 160}" r="4" fill="currentColor"><title>${esc(p.day)}: ${esc(p.value)}</title></circle>`).join('')}</svg><div class="chart-labels"><span>${esc(points[0].day)}</span><span>${esc(points.at(-1).day)}</span></div><details class="chart-data"><summary>Показать данные графика</summary>${table(['Дата (UTC)', 'Запросы'], points.map(p => `<tr><td>${esc(p.day)}</td><td>${num(p.value)}</td></tr>`))}</details>`;
}

function message(box, role, text) {
  box.querySelector('.chat-empty')?.remove();
  const m = document.createElement('div');
  m.className = 'chat-message ' + role;
  const label = document.createElement('span');
  label.className = 'chat-role';
  label.textContent = window.QuasarI18n.t(role === 'user' ? 'Вы' : 'Модель');
  const content = document.createElement('div');
  content.dataset.noI18n = '';
  if(role==='assistant')QuasarWidgets.renderMessageCode(content,text);else content.textContent = text;
  m.append(label, content);
  box.append(m);
  return content;
}

async function createKey() {
  try {
    models = (await api('/account/models')).data;
    const goal = getGoal();
    const recommended = models.find(m => m.id === testModel)?.id
      || models.find(m => m.id === requestedModel)?.id
      || models.find(m => m.id === preferences.model)?.id
      || pickModelForGoal(goal)
      || models[0]?.id;
    if (!models.length) return toast('Администратор ещё не подключил модели');

    dialog(`<h2>Создайте ключ для запросов</h2><p>Ключ нужен, чтобы отправлять сообщения выбранным моделям от вашего аккаунта. После создания вы сможете получить ответ прямо здесь — без кода.</p><form class="form" id="keyform"><label>Название ключа<input name="name" required maxlength="100" placeholder="Моё приложение" value="${esc(window.QuasarI18n.t('Мой первый ключ'))}"></label><div class="model-checks-field"><div class="model-checks-head"><span class="model-checks-label" id="model-checks-label">К каким моделям дать доступ</span>${models.length > 1 ? '<button type="button" class="subtle model-select-toggle" id="toggle-all-models" aria-pressed="false">Выбрать все</button>' : ''}</div><div class="model-checks" role="group" aria-labelledby="model-checks-label">${models.map(m => `<label><input type="checkbox" name="models" value="${esc(m.id)}" ${m.id === recommended ? 'checked' : ''}><span data-no-i18n>${esc(m.id)}</span></label>`).join('')}</div></div><p class="inline-error" id="keyerror" role="alert"></p><div class="actions"><button type="button" class="outline" data-close>Отмена</button><button class="btn">Создать</button></div></form>`);

    const checkboxes = [...modal.querySelectorAll('.model-checks input[type=checkbox]')];
    const toggleAll = $('#toggle-all-models');
    const syncToggle = () => {
      if (!toggleAll) return;
      const allChecked = checkboxes.length > 0 && checkboxes.every(c => c.checked);
      toggleAll.textContent = QuasarI18n.t(allChecked ? 'Снять выбор' : 'Выбрать все');
      toggleAll.setAttribute('aria-pressed', String(allChecked));
    };
    if (toggleAll) {
      syncToggle();
      toggleAll.onclick = () => {
        const allChecked = checkboxes.every(c => c.checked);
        checkboxes.forEach(c => { c.checked = !allChecked; });
        syncToggle();
      };
      checkboxes.forEach(c => c.addEventListener('change', syncToggle));
    }

    $('#keyform').onsubmit = async e => {
      e.preventDefault();
      const button = e.target.querySelector('.btn');
      if (button.disabled) return;
      button.disabled = true;
      const f = new FormData(e.target);
      try {
        const selected = f.getAll('models');
        if (!selected.length) throw Error('Выберите хотя бы одну модель');
        const k = await api('/account/keys', { method: 'POST', body: JSON.stringify({ name: f.get('name'), models: selected }) });
        const promptForSnippet = window.QuasarI18n.t(goalConfig(goal)?.defaultPrompt || 'Привет!');
        const snippets = QuasarUI.connectionSamples({
          baseUrl: location.origin + prefix,
          model: selected[0],
          prompt: promptForSnippet,
          maxTokens: 128,
          key: k.key
        });

        dialog(`<h2>Ключ готов</h2><p>Сохраните ключ: его полное значение показывается только сейчас. Затем отправьте сообщение модели прямо в кабинете.</p><pre class="snippet" data-no-i18n>${esc(k.key)}</pre><div class="actions key-ready-actions"><button class="btn" id="test-created">Получить первый ответ</button><button class="outline" id="copykey">Скопировать ключ</button><button class="outline" data-close>Закрыть</button></div><p class="key-ready-note">Запрос отправится только после нажатия «Отправить» и использует общую квоту аккаунта.</p><details class="key-integration"><summary>Подключить к приложению</summary><p>Используйте этот ключ и выбранную модель в своём приложении.</p><p class="snippet-label">Промпт для ИИ</p><pre class="snippet" data-code-language="aiPrompt" data-no-i18n>${esc(snippets.aiPrompt)}</pre><p class="snippet-label">.env</p><pre class="snippet" data-code-language="env" data-no-i18n>${esc(snippets.env)}</pre><p class="snippet-label">cURL</p><pre class="snippet" data-code-language="curl" data-no-i18n>${esc(snippets.curl)}</pre><p class="snippet-label">Python</p><pre class="snippet" data-code-language="python" data-no-i18n>${esc(snippets.python)}</pre></details>`);

        $('#copykey').onclick = () => navigator.clipboard.writeText(k.key).then(() => toast('Ключ скопирован')).catch(() => toast('Выделите и скопируйте ключ вручную'));
        $('#test-created').onclick = () => {
          testKey = k.key;
          testModel = selected[0];
          conversation = [];
          lastQuestSample = null;
          if (playgroundDraft === null && goalConfig(goal)) playgroundDraft = window.QuasarI18n.t(goalConfig(goal).defaultPrompt);
          modal.close();
          navigate('playground');
        };
        render();
      } catch (err) {
        if ($('#keyerror')) $('#keyerror').textContent = err.message;
        button.disabled = false;
      }
    };
  } catch (e) {
    toast(e.message);
  }
}

document.querySelectorAll('nav button').forEach(b => b.onclick = () => {
  if (busy) return toast('Дождитесь ответа модели');
  navigate(b.dataset.page);
});

$('#refresh').onclick = () => busy ? toast('Дождитесь ответа модели') : load();

$('#logout').onclick = async () => {
  try {
    await api('/auth/logout', { method: 'POST', body: '{}' });
    renderVersion++;
    me = null;
    csrf = '';
    testKey = '';
    testModel = '';
    conversation = [];
    goalSeeded = false;
    playgroundDraft = null;
    lastQuestSample = null;
    activeQuestTab = 'opencode';
    delete $('#identity').dataset.noI18n;
    $('#identity').textContent = 'Войдите в аккаунт';
    $('#logout').hidden = true;
    $('#googleLink').hidden = true;
    auth();
  } catch (e) { toast(e.message); }
};

$('#googleLink').onclick = () => location.assign('/auth/google/start');

try {
  options = await api('/auth/options');
  prefix = (await api('/client-config')).prefix;
  await load();
  const status = new URLSearchParams(location.search).get('oauth');
  if (status) toast(({ link_required: 'Войдите по email и привяжите Google из кабинета.', linked: 'Google привязан', cancelled: 'Вход отменён', failed: 'Не удалось войти через Google' })[status] || '');
  if (status) history.replaceState(null, '', '/app');
} catch (e) {
  root.innerHTML = `<div class="error-box" role="alert">${esc(e.message)}</div>`;
}

window.addEventListener('quasar-language', async () => {
  if (me && me.role === 'user' && !busy) {
    const fields = QuasarUI.captureForm(root);
    await render();
    QuasarUI.restoreForm(root, fields);
  }
});

function renderUsage(rows) {
  root.innerHTML = heading() + `<div class="panel"><div class="panel-head"><div><h2>История попыток</h2><p>Последние 100 попыток через ваши ключи, включая резервные. Фильтры и экспорт относятся к этому списку.</p></div><button class="outline" id="export-usage">Экспорт CSV</button></div><div class="request-filters"><input type="search" id="usage-search" placeholder="Поиск по модели или ключу" aria-label="Поиск по модели или ключу" maxlength="200"><select id="usage-status" aria-label="Статус запроса"><option value="all">Все статусы</option><option value="ok">Успешно</option><option value="error">Ошибка</option></select></div><p id="usage-count" role="status"></p><div id="usage-results"></div></div>`;
  let filtered = [];
  const draw = () => {
    const q = $('#usage-search').value.trim().toLowerCase(), status = $('#usage-status').value;
    filtered = rows.filter(r => (status === 'all' || r.status === status) && [r.model, r.key_name, r.channel].join(' ').toLowerCase().includes(q));
    $('#usage-count').textContent = QuasarI18n.t('Найдено попыток') + ': ' + filtered.length;
    $('#export-usage').disabled = !filtered.length;
    $('#usage-results').innerHTML = table(['Время', 'Ключ / модель', 'Статус', 'Вход / выход', 'Задержка', 'Стоимость, USD', 'Детали'], filtered.map(r => `<tr><td>${esc(new Date(r.ts).toLocaleString(QuasarI18n.locale()))}</td><td><span data-no-i18n>${esc(r.key_name)}</span><br><span class="mono" data-no-i18n>${esc(r.model)}</span></td><td><span class="usage-status ${r.status === 'ok' ? 'is-ok' : 'is-error'}">${r.status === 'ok' ? 'Успешно' : 'Ошибка'}</span><br><small>HTTP ${esc(r.http_status)}</small></td><td>${num(r.prompt_tokens)} / ${num(r.completion_tokens)}</td><td>${num(r.latency_ms)} мс</td><td>${esc(QuasarUI.formatUsd(r.cost_usd, QuasarI18n.locale()))}</td><td><button class="outline" data-usage-detail="${esc(r.id)}" aria-label="${esc(QuasarI18n.t('Детали запроса') + ' ' + r.id)}">Детали</button></td></tr>`));
    document.querySelectorAll('[data-usage-detail]').forEach(b => b.onclick = () => {
      const r = rows.find(x => String(x.id) === b.dataset.usageDetail);
      if (!r) return;
      dialog(`<h2>Детали запроса</h2><p>Метаданные попытки. Содержимое сообщений здесь не отображается.</p><dl class="request-details">${[['ID', r.id], ['Время', new Date(r.ts).toLocaleString(QuasarI18n.locale())], ['Ключ', r.key_name], ['Модель', r.model], ['Канал', r.channel], ['HTTP', r.http_status], ['Задержка', num(r.latency_ms) + ' ' + QuasarI18n.t('мс')], ['Вход / выход', num(r.prompt_tokens) + ' / ' + num(r.completion_tokens)], ['Учёт', r.usage_estimated ? 'Оценка' : 'Usage провайдера'], ['Стоимость, USD', QuasarUI.formatUsd(r.cost_usd, QuasarI18n.locale())], ['Потоковый ответ', r.stream ? 'Да' : 'Нет']].map(([label, value]) => `<div><dt>${esc(QuasarI18n.t(label))}</dt><dd ${['Учёт', 'Потоковый ответ'].includes(label) ? '' : 'data-no-i18n'}>${esc(value)}</dd></div>`).join('')}</dl>${r.status === 'error' ? `<p class="notice">${esc(QuasarI18n.t(connectionHelp(r.http_status)))}</p>` : ''}<button class="outline" data-close>Закрыть</button>`);
    });
  };
  $('#usage-search').oninput = draw;
  $('#usage-status').onchange = draw;
  $('#export-usage').onclick = () => QuasarUI.downloadCsv('quasar-usage-' + new Date().toISOString().slice(0, 10) + '.csv', [['timestamp_utc', 'key_name', 'model', 'channel', 'status', 'http_status', 'input_tokens', 'output_tokens', 'latency_ms', 'estimated_cost_usd', 'usage_estimated'], ...filtered.map(r => [new Date(r.ts).toISOString(), r.key_name, r.model, r.channel, r.status, r.http_status, r.prompt_tokens, r.completion_tokens, r.latency_ms, r.cost_usd, Boolean(r.usage_estimated)])]);
  draw();
}
