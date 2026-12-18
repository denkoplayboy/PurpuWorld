import './style.css';
import { flatPlanet, type PlanetApi } from './planet/fallback';
import { stages, stageOf } from './planet/cities';
import { PlanetView, styleCode, type CellPaint } from './planet/planet';
import { saveChoice, type QualityName } from './planet/quality';
import { fetchWorld, act, whenExpired, ApiError, insideTelegram, devAs, setDevAs, type Action, type Player, type WorldView, type SectorView, type Memory } from './api';
import { hourIn, skyAt, TIMEZONES } from './daynight';
import { setupHearts, heartsVisible, heartsRefresh } from './hearts';
import { sameForms } from '../shared/forms.mjs';
import { setupLive, onLive, serverNow } from './live';
import * as fx from './fx';
import { setupTests } from './tests';
import { ACTIVE_BANK, BANK, THEMES, genderize } from '../shared/questions.mjs';
import { NAMES, named, about } from '../shared/names.mjs';

const tg = window.Telegram?.WebApp;
const NAME: Record<Player, string> = NAMES;
const STYLES: [string, string][] = [['glow', 'Сияние'], ['crystal', 'Кристалл'], ['stripes', 'Полоски'], ['dots', 'Точки']];
const SWATCHES = ['#a855f7', '#ec4899', '#f472b6', '#8b5cf6', '#39ff88', '#22d3ee', '#facc15', '#fb923c', '#60a5fa', '#f43f5e'];

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Окончание по роду: fem('сделал', 'pupu') → «сделала». */
const fem = (stem: string, p: Player | null) => (p === 'pupu' ? `${stem}а` : stem);

// ───────── состояние ─────────
let world: WorldView | null = null;
let selected = -1;
// Экран: планета или тесты. Вид планеты (с секторами или без) выбирают долгим нажатием на «Планета».
let screenMode: 'planet' | 'tests' = 'planet';
type PlanetLook = 'sectors' | 'clean';
let planetLook: PlanetLook = localStorage.getItem('pwPlanetLook') === 'clean' ? 'clean' : 'sectors';
let tab: 'world' | 'album' | 'hearts' = 'world';
let albumFilter: 'all' | Player = 'all';
// Черновик вопроса для захвата: из банка или свой.
let draft: { kind: 'bank'; id: string } | { kind: 'custom'; text: string; theme: string } | null = null;
let draftSector = -1;
// Сектор, в котором сейчас правят свой ответ (-1 — нигде).
let editing = -1;
// Черновик стиля в настройках: карта меняется только по «Готово», а не пока крутишь палитру.
let lookDraft: { color: string; style: string } | null = null;
let busy = false;
// Вне Telegram время можно задать в адресе (?hour=16.75) или в настройках — для отладки дня и ночи.
const hourParam = new URLSearchParams(location.search).get("hour");
let hourOverride: number | null = !insideTelegram && hourParam !== null && !Number.isNaN(Number(hourParam)) ? Number(hourParam) : null;

// Без WebGL (старый WebView, компьютер без ускорения) конструктор сцены бросает ошибку — играем без 3D.
function makePlanet(): PlanetApi {
  try {
    return new PlanetView($('scene'));
  } catch (e) {
    console.warn('3D-планета недоступна:', e);
    return flatPlanet($('scene'));
  }
}
const planet = makePlanet();
const SECTORS = planet.cells.length;

// ───────── Telegram ─────────
function setupTelegram(): void {
  if (!tg) return;
  tg.ready();
  tg.expand();
  if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes(); // свайп вниз крутит планету, а не закрывает приложение
  if (tg.isVersionAtLeast('6.1')) {
    tg.setHeaderColor('#120b2a');
    tg.setBackgroundColor('#120b2a');
  }
  if (tg.isVersionAtLeast('7.10')) tg.setBottomBarColor('#120b2a');
  document.documentElement.classList.toggle('is-telegram', insideTelegram);
}
const haptic = (k: 'success' | 'error' | 'light') => {
  if (!tg?.isVersionAtLeast('6.1')) return;
  if (k === 'light') tg.HapticFeedback.impactOccurred('light');
  else tg.HapticFeedback.notificationOccurred(k);
};

// ───────── сцена не прыгает от клавиатуры ─────────
const isTyping = () => {
  const a = document.activeElement as HTMLInputElement | null;
  return Boolean(a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['range', 'color', 'button'].includes(a.type))));
};
/**
 * Клавиатура телефона уменьшает окно: раньше вместе с ним сжималась сцена, и планета прыгала вверх-вниз,
 * а на iOS страница ещё и прокручивалась. Высоту сцены держим, пока открыта клавиатура, и после неё
 * возвращаем прокрутку на место — планета остаётся в центре всего экрана.
 */
function setupStage(): void {
  const scene = $('scene');
  let w = innerWidth;
  let h = innerHeight;
  const apply = () => {
    const nw = innerWidth;
    const nh = innerHeight;
    if (nw === w && nh < h && isTyping()) return;
    w = nw;
    h = nh;
    scene.style.height = `${h}px`;
  };
  apply();
  addEventListener('resize', apply);
  tg?.onEvent('viewportChanged', apply);
  document.addEventListener('focusout', () =>
    setTimeout(() => {
      if (isTyping()) return;
      planet.pause('typing', false);
      if (scrollX || scrollY) scrollTo(0, 0);
      apply();
    }, 120),
  );
  // Пока печатают, планета стоит: на телефоне каждый её кадр заново размывает стекло листа под клавиатурой,
  // и набор текста начинал подтормаживать.
  document.addEventListener('focusin', () => {
    if (isTyping()) planet.pause('typing', true);
  });
  // Взялся за планету посреди набора — клавиатура прячется, планета снова живая.
  scene.addEventListener('pointerdown', () => {
    if (isTyping()) (document.activeElement as HTMLElement).blur();
    planet.pause('typing', false); // и когда поле уже убрали с экрана, а событие ухода фокуса не пришло
  });
}

// ───────── время суток ─────────
function updateSky(): void {
  const me = world?.me;
  const tz = me ? TIMEZONES[me] : undefined; // гость — по своему времени
  const h = hourOverride ?? hourIn(tz);
  const { day, gold } = skyAt(h);
  planet.setSky(day, gold);
  const root = document.documentElement.style;
  root.setProperty('--day', day.toFixed(3));
  root.setProperty('--gold', gold.toFixed(3));
  document.documentElement.classList.toggle('is-night', day < 0.5);
}

// ───────── мир ─────────
const timeLeft = (until: number) => {
  const total = Math.ceil(Math.max(0, until - serverNow()) / 60_000);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? `${h} ч ${m} мин` : `${m} мин`;
};
const isLocked = (s: SectorView) => s.lockedUntil > serverNow();

function memoriesOf(w: WorldView): Memory[] {
  return w.sectors.flatMap((s) => s.memories.filter((m): m is Memory => 'question' in m));
}

// Какие сектора были под защитой при последней покраске: защита кончается сама, без хода и без нового вида мира.
let paintedLocks = '';
const locksKey = (w: WorldView) => w.sectors.map((s) => (s.owner && isLocked(s) ? 1 : 0)).join('');

function paintSectors(w: WorldView): void {
  paintedLocks = locksKey(w);
  const paint: CellPaint[] = w.sectors.map((s) => ({
    color: s.owner ? w.players[s.owner].color : null,
    style: s.owner ? styleCode(w.players[s.owner].style) : 0,
    locked: Boolean(s.owner) && isLocked(s),
    awaiting: Boolean(s.awaiting),
  }));
  planet.paintCells(paint);
}

/** Время идёт и без ходов: снять метку защиты с планеты и обновить «ещё N мин» на открытом листе. */
function tickTime(): void {
  updateSky();
  if (!world) return;
  const changed = paintedLocks !== locksKey(world);
  if (changed) {
    paintSectors(world);
    planet.select(selected);
  }
  const s = selected >= 0 && !$('sheet').hidden && !busy ? world.sectors[selected] : null;
  if (s && (changed || isLocked(s) || s.myAttempts?.blockedUntil)) refreshSheetSafely();
}

function applyWorld(w: WorldView): void {
  // Ответ фонового опроса мог прийти позже ответа на ход: старый вид не должен откатить планету.
  if (world && w.now < world.now) return;
  world = w;
  paintSectors(w);
  planet.select(selected);
  planet.setCities(w.sectors.map((s) => s.cityLevel));
  if (w.me) fx.tint(w.players[w.me].color);
  renderScore();
  if (selected >= 0 && !$('sheet').hidden && !busy) refreshSheetSafely();
  if (tab === 'album') renderAlbum();
  if (tab === 'hearts') renderNews();
  tests.refresh();
  renderBadge();
  heartsRefresh();
  maybePromptPending();
  updateSky();
}

/** Число на кнопке «Тесты»: сколько дилемм ждут твоего хода. */
function renderBadge(): void {
  const n = tests.badge();
  const el = $('tests-badge');
  el.hidden = n === 0;
  el.textContent = n ? String(n) : '';
}

// Подпись Telegram устарела: опрос больше ничего не даст, просим открыть приложение заново.
let sessionOver = false;
whenExpired(() => {
  if (sessionOver) return;
  sessionOver = true;
  document.body.insertAdjacentHTML('beforeend', `<div class="expired glass" role="alert"><p>Приложение открыто больше суток. Закрой его и открой заново, чтобы играть дальше.</p>${tg ? '<button type="button" class="cta cta--inline">Закрыть</button>' : ''}</div>`);
  document.querySelector('.expired button')?.addEventListener('click', () => tg?.close());
});

async function refresh(): Promise<void> {
  if (sessionOver) return;
  try {
    const w = await fetchWorld();
    if (w) applyWorld(w); // null — с прошлого раза ничего не изменилось
  } catch (e) {
    if (e instanceof ApiError && e.code === 'expired') return;
    toast('Планета не отвечает. Попробую ещё раз чуть позже.');
  }
}

function renderScore(): void {
  if (!world) return;
  const count = { pupu: 0, denko: 0 };
  for (const s of world.sectors) if (s.owner) count[s.owner] += 1;
  const dot = (p: Player) => `<i class="dot" style="--c:${world!.players[p].color}"></i>`;
  $('score').innerHTML = `${dot('pupu')}<b>${count.pupu}</b><span class="vs">${NAME.pupu} · ${NAME.denko}</span><b>${count.denko}</b>${dot('denko')}`;
  $('score').setAttribute('aria-label', `${NAME.pupu}: ${count.pupu} секторов, Денко: ${count.denko}`);
}

// Если игрок отвоевал сектор и закрыл приложение, не рассказав о себе, — напомним.
let promptedPending = false;
function maybePromptPending(): void {
  if (!world?.me || promptedPending || selected >= 0 || screenMode !== 'planet') return;
  const s = world.sectors.find((x) => x.owner === world!.me && (x.awaiting === 'same' || x.awaiting === 'new'));
  if (!s) return;
  promptedPending = true;
  openSector(s.id);
}

// ───────── нижний лист ─────────
function openSector(id: number): void {
  if (selected !== id) editing = -1;
  selected = id;
  planet.select(id);
  if (draftSector !== id) {
    draft = null;
    draftSector = id;
  }
  $('sheet').hidden = false;
  $('sheet').scrollTop = 0;
  renderSheet();
  centerOn(id);
  haptic('light');
}

function closeSheet(): void {
  $('sheet').hidden = true;
  selected = -1;
  editing = -1;
  planet.select(-1);
}

/**
 * Вертикаль, на которую ставим выбранный сектор: середина места между верхней панелью и листом
 * (−1 низ экрана, 1 верх). Если лист не перекрывает середину экрана — ровно центр экрана.
 */
function focusY(): number {
  const H = $('scene').clientHeight || innerHeight;
  const top = $('score').getBoundingClientRect().bottom + 8;
  const sheet = $('sheet');
  const bottom = sheet.hidden ? H : Math.min(H, sheet.getBoundingClientRect().top - 8);
  const mid = bottom > H / 2 + 40 ? H / 2 : (top + bottom) / 2;
  return 1 - (2 * mid) / H;
}

/** Повернуть планету к сектору, когда лист уже нарисован и его высота известна. */
function centerOn(id: number): void {
  requestAnimationFrame(() => {
    if (selected === id) planet.flyTo(id, focusY());
  });
}

/**
 * Лист перерисовался (ход, обновление мира). Планету при этом не двигаем — иначе после захвата она
 * «уезжала». Поправляем, только если подросший лист закрыл выбранный сектор, а человек не крутил планету сам.
 */
function keepCentered(): void {
  const id = selected;
  if (id < 0 || planet.focused !== id || $('sheet').hidden) return;
  requestAnimationFrame(() => {
    if (selected !== id || planet.flying) return;
    const p = planet.screenOf(id);
    if (!p || p.y > $('sheet').getBoundingClientRect().top - 24) planet.flyTo(id, focusY());
  });
}

function questionText(text: string, about: Player | null): string {
  return genderize(text, about ?? 'pupu');
}

function themeChip(theme: string): string {
  const t = THEMES[theme as keyof typeof THEMES] ?? THEMES.misc;
  return `<span class="theme">${t.emoji} ${t.label}</span>`;
}

function pickBank(): void {
  const used = new Set([...(world?.usedBankIds ?? []), ...(world?.hiddenBankIds ?? []), ...(world?.toldBankIds ?? [])]);
  const free = ACTIVE_BANK.filter((q) => !used.has(q.id) && !(draft?.kind === 'bank' && draft.id === q.id));
  const pool = free.length ? free : ACTIVE_BANK.filter((q) => !used.has(q.id));
  const q = pool[Math.floor(Math.random() * pool.length)];
  draft = q ? { kind: 'bank', id: q.id } : { kind: 'custom', text: '', theme: 'misc' };
}

/** Блок выбора вопроса: вопрос из банка (с «другим») или свой вопрос с темой. */
function questionPicker(me: Player): string {
  if (!draft) pickBank();
  if (draft!.kind === 'bank') {
    const q = BANK.find((x) => x.id === (draft as { id: string }).id)!;
    return `<div class="qcard">
        ${themeChip(q.theme)}
        <p class="qcard__text">${esc(questionText(q.text, me))}</p>
        <div class="row">
          <button type="button" class="ghost" data-act="reroll">🎲 Другой вопрос</button>
          <button type="button" class="ghost" data-act="custom">✏️ Свой вопрос</button>
          <button type="button" class="ghost ghost--danger" data-act="hide-q" aria-label="Убрать этот вопрос из банка">🗑 Убрать из банка</button>
        </div>
      </div>`;
  }
  const d = draft as { text: string; theme: string };
  const chips = Object.entries(THEMES)
    .map(([k, t]) => `<button type="button" class="pill ${k === d.theme ? 'is-on' : ''}" data-theme="${k}" aria-pressed="${k === d.theme}">${t.emoji} ${t.label}</button>`)
    .join('');
  return `<div class="qcard">
      <label class="field"><span>Свой вопрос о себе</span>
        <textarea id="custom-q" rows="2" maxlength="140" placeholder="Например: какое слово я говорю чаще всего?">${esc(d.text)}</textarea></label>
      <p class="muted small">Тема для поиска в альбоме</p>
      <div class="chips">${chips}</div>
      <button type="button" class="ghost" data-act="bank">↩ Вопрос из банка</button>
    </div>`;
}

const answerField = (label: string, id = 'answer', value = '') => `<label class="field"><span>${label}</span>
  <input id="${id}" maxlength="80" autocomplete="off" enterkeyhint="done" placeholder="Коротко: 1–3 слова" value="${esc(value)}" />
  <small class="muted">Регистр, падеж и число не важны. Несколько верных вариантов — через «/»: кот / котик</small></label>`;

// «с первой попытки», «со второй», «с третьей», дальше цифрами.
const FROM_TRY = ['', 'с первой попытки', 'со второй попытки', 'с третьей попытки'];
const fromTry = (n: number) => FROM_TRY[n] ?? `с ${n}-й попытки`;
const tags = (list: string[]) => list.map((w) => `<span class="tag">${esc(w)}</span>`).join(' ');

/** Как угадали — одной строкой: «со второй попытки · подошёл «котик» из 3 вариантов». У старых воспоминаний — пусто. */
function howGuessed(m: Memory): string {
  if (!m.tries) return '';
  let t = fromTry(m.tries);
  if (m.variants && m.variants > 1 && m.matched) t += ` · подошёл «${m.matched}» из ${m.variants} вариантов`;
  return t;
}

function memoriesList(s: SectorView): string {
  const list = s.memories.filter((m): m is Memory => 'question' in m);
  if (!list.length) return '';
  return `<h4 class="sheet__sub">Воспоминания здесь</h4><ul class="mini-album">${list.reverse()
    .map((m) => `<li><button type="button" data-memory="${esc(m.id)}">${THEMES[m.theme as keyof typeof THEMES]?.emoji ?? '🪐'} ${esc(questionText(m.question, m.about))} — <b>${esc(m.answer)}</b>${m.tries ? ` <small class="muted">· ${esc(fromTry(m.tries))}</small>` : ''}</button></li>`)
    .join('')}</ul>`;
}

function renderSheet(): void {
  if (!world || selected < 0) return;
  const s = world.sectors[selected];
  const me = world.me;
  const body = $('sheet-body');
  const ownerTag = s.owner
    ? `<span class="owner" style="--c:${world.players[s.owner].color}">${NAME[s.owner]}</span>`
    : `<span class="owner owner--neutral">нейтральный</span>`;
  // ‹ › — к соседним секторам по номеру (по кругу: после последнего — первый)
  let html = `<h3 class="sheet__title"><span class="sector-nav">
      <button type="button" class="nav-arrow" data-nav="-1" aria-label="Сектор №${((s.id - 1 + SECTORS) % SECTORS) + 1}">‹</button>
      <span>Сектор №${s.id + 1}</span>
      <button type="button" class="nav-arrow" data-nav="1" aria-label="Сектор №${((s.id + 1) % SECTORS) + 1}">›</button></span> ${ownerTag}</h3>`;

  if (s.cityLevel) {
    const stage = stageOf(s.cityLevel);
    html += `<div class="city-info"><strong>${stages[stage]}</strong>Уровень ${s.cityLevel}
      <span aria-hidden="true">${stages.map((_, i) => `<i class="${i <= stage ? 'lit' : ''}"></i>`).join('')}</span></div>`;
  }
  if (!me) {
    html += `<p class="muted">Это планета для двоих. Можно крутить и смотреть, а играть могут только Аня и Денко.</p>`;
    body.innerHTML = html;
    return;
  }
  const rival: Player = me === 'pupu' ? 'denko' : 'pupu';
  const left = world.players[me].neutralLeft;

  // Опустевший сектор можно занять и сверх своей половины (правило — captureNeutral в shared/game.mjs).
  const emptied = !s.owner && s.memories.length > 0;
  if (!s.owner) {
    if (left <= 0 && !emptied) {
      html += `<p>Ты ${fem('занял', me)} свою половину планеты. Нейтральные больше брать нельзя — отвоёвывай сектора у ${named(rival, 'gen')}, угадывая факты.</p>`;
    } else {
      html += `<p class="muted">Ответь на вопрос о себе — сектор станет твоим. Потом ${NAME[rival]} сможет его отвоевать, только угадав ответ. ${emptied ? 'Сектор опустел, поэтому в твою половину не считается.' : `Свободных захватов: <b>${left}</b>.`}</p>`;
      html += questionPicker(me) + answerField('Твой ответ о себе');
      html += `<button type="button" class="cta" data-act="capture">Захватить</button>`;
    }
  } else if (s.owner === me) {
    if (s.awaiting === 'same' && s.q) {
      html += `<p>Сектор твой! Теперь ответь о себе на тот же вопрос — его будут угадывать.</p>
        <p class="muted">Успей за ${timeLeft(s.lockedUntil)}, иначе сектор снова станет ничьим.</p>
        <div class="qcard">${themeChip(s.q.theme)}<p class="qcard__text">${esc(questionText(s.q.text, me))}</p></div>
        ${answerField('Твой ответ о себе')}<button type="button" class="cta" data-act="answer">Спрятать факт</button>`;
    } else if (s.awaiting === 'new') {
      html += `<p>Сектор твой! На прежний вопрос вы оба уже ответили — выбери новый и расскажи о себе.</p>`;
      html += `<p class="muted">Успей за ${timeLeft(s.lockedUntil)}, иначе сектор снова станет ничьим.</p>`;
      html += questionPicker(me) + answerField('Твой ответ о себе');
      html += `<button type="button" class="cta" data-act="answer">Спрятать факт</button>`;
    } else {
      const variants = variantCount(s.myAnswer);
      if (s.q && editing === s.id) {
        html += `<div class="qcard">${themeChip(s.q.theme)}<p class="qcard__text">${esc(questionText(s.q.text, me))}</p>
          ${answerField('Новый ответ', 'answer', s.myAnswer ?? '')}
          <p class="muted small">Если ответ поменяется, у ${named(rival, 'gen')} попытки в этом секторе начнутся заново, а в журнале появится запись — без самого ответа.</p>
          <div class="row row--end"><button type="button" class="ghost" data-act="edit-cancel">Отмена</button>
          <button type="button" class="cta cta--inline" data-act="edit">Сохранить</button></div></div>`;
      } else if (s.q) {
        html += `<div class="qcard">${themeChip(s.q.theme)}<p class="qcard__text">${esc(questionText(s.q.text, me))}</p>
          <div class="my-answer"><span>Твой ответ: <b>${esc(s.myAnswer)}</b>${variants > 1 ? ` <small class="muted">· засчитается любой из ${variants} ${plural(variants, 'варианта', 'вариантов', 'вариантов')}</small>` : ''}</span>
          <button type="button" class="ghost ghost--sm" data-act="edit-open" aria-label="Изменить свой ответ">✏️ Изменить</button></div></div>`;
      }
      html += isLocked(s) ? `<p class="lock">🛡 Под защитой ещё ${timeLeft(s.lockedUntil)}</p>` : `<p class="muted">Защита кончилась: ${NAME[rival]} может пробовать угадать.</p>`;
      const tried = s.missed?.length ? s.missed : s.theirWrong ?? [];
      if (tried.length) {
        html += `<p class="muted small">${NAME[rival]} ${fem('пробовал', rival)} ${tried.length} ${plural(tried.length, 'раз', 'раза', 'раз')}: ${tags(tried)}</p>`;
      }
    }
  } else {
    // сектор соперника
    const a = s.myAttempts ?? { left: world.limits.attempts, blockedUntil: 0, wrong: [] };
    if (s.awaiting) {
      html += `<p class="muted">${NAME[rival]} ещё прячет здесь факт о себе. Загляни позже.</p>`;
    } else if (isLocked(s)) {
      html += s.q ? `<div class="qcard">${themeChip(s.q.theme)}<p class="qcard__text">${esc(questionText(s.q.text, rival))}</p></div>` : '';
      html += `<p class="lock">🛡 Сектор под защитой ещё ${timeLeft(s.lockedUntil)}. Пока можно подумать над ответом.</p>`;
    } else if (a.blockedUntil) {
      html += `<p class="lock">⏳ Попытки кончились. Новые будут через ${timeLeft(a.blockedUntil)}.</p>`;
    } else if (s.q) {
      const dots = Array.from({ length: world.limits.attempts }, (_, i) => `<i class="try ${i < a.left ? 'is-on' : ''}"></i>`).join('');
      const tried = s.missed?.length ? s.missed : a.wrong;
      const attempt = world.limits.attempts - a.left + 1;
      // Номер попытки в этом заходе и сколько всего было по этому факту (с прошлыми заходами).
      const total = tried.length > a.wrong.length ? ` · всего по этому факту — ${tried.length + 1}-я` : '';
      html += `<p class="muted">Угадай, что ${NAME[rival]} ${fem('ответил', rival)} о себе, и сектор твой.</p>
        <div class="qcard">${themeChip(s.q.theme)}<p class="qcard__text">${esc(questionText(s.q.text, rival))}</p></div>
        <label class="field"><span>Попытка ${attempt} из ${world.limits.attempts} <span class="tries" aria-label="Осталось попыток: ${a.left}">${dots}</span><small class="muted">${total}</small></span>
          <input id="guess" maxlength="80" autocomplete="off" enterkeyhint="go" placeholder="Что ${NAME[rival]} ${fem('ответил', rival)}?" /></label>
        ${tried.length ? `<p class="muted small">Уже не то: ${tags(tried)}</p>` : ''}
        <button type="button" class="cta" data-act="guess">Угадать</button>`;
    }
  }
  html += memoriesList(s);
  body.innerHTML = html;
  // Поле ввода могло исчезнуть вместе с фокусом, а Safari в этом случае не сообщает об уходе фокуса.
  planet.pause('typing', isTyping());
  body.querySelectorAll<HTMLElement>('button').forEach(fx.pressable);
  body.querySelector<HTMLInputElement>('#answer, #guess')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') body.querySelector<HTMLButtonElement>('.cta')?.click();
  });
  keepCentered();
}

function readDraftQuestion(): object | undefined {
  if (!draft) return undefined;
  if (draft.kind === 'bank') return { bankId: draft.id };
  const text = ($('custom-q') as HTMLTextAreaElement | null)?.value ?? draft.text;
  return { custom: text, theme: draft.theme };
}

async function doAction(kind: 'capture' | 'answer' | 'guess' | 'edit', btn: HTMLButtonElement): Promise<void> {
  if (!world?.me || busy) return;
  const me = world.me;
  const sectorId = selected;
  const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value.trim() ?? '';
  const body: Record<string, unknown> = { sector: sectorId };
  if (kind === 'guess') {
    body.guess = val('guess');
    if (!body.guess) return toast('Напиши догадку');
  } else {
    body.answer = val('answer');
    if (!body.answer) return toast('Напиши ответ о себе');
    const s = world.sectors[sectorId];
    if (kind === 'capture' || (kind === 'answer' && s.awaiting === 'new')) {
      body.question = readDraftQuestion();
      if (draft?.kind === 'custom' && !(body.question as { custom: string }).custom.trim()) return toast('Напиши свой вопрос');
    }
  }
  busy = true;
  btn.disabled = true;
  try {
    const res = await act(kind, body);
    const at = planet.screenOf(sectorId);
    const color = res.world.players[me].color;
    busy = false;
    // Пока шёл запрос, человек мог перелистнуть на другой сектор и начать писать там — его черновик не трогаем.
    const same = selected === sectorId;
    if (draftSector === sectorId) draft = null;
    if (kind === 'edit' && editing === sectorId) editing = -1;
    applyWorld(res.world);
    if (kind === 'edit') {
      haptic('success');
      toast('Ответ изменён');
    } else if (kind === 'capture') {
      if (at) fx.captured(at.x, at.y, color);
      haptic('success');
      toast('Сектор твой! Защита — 24 часа.');
    } else if (kind === 'answer') {
      if (at) fx.memory(at.x, at.y, color);
      haptic('success');
      toast('Факт спрятан. Пусть угадывают!');
    } else if (res.correct) {
      if (at) {
        fx.captured(at.x, at.y, color);
        setTimeout(() => {
          const p = planet.screenOf(sectorId);
          if (p) fx.memory(p.x, p.y, color);
        }, 650);
      }
      haptic('success');
      const how = res.memory ? howGuessed(res.memory) : '';
      toast(`Угадано${how ? ` ${how}` : ''}! ${res.need === 'same' ? 'Теперь ответь о себе на тот же вопрос.' : 'Выбери новый вопрос о себе.'}`);
    } else {
      if (at) fx.missed(at.x, at.y);
      haptic('error');
      toast(res.attemptsLeft ? `Мимо. Осталось попыток: ${res.attemptsLeft}` : 'Мимо. Попытки кончились — сектор откроется через сутки.');
    }
    if (same) renderSheet();
  } catch (e) {
    busy = false;
    btn.disabled = false;
    haptic('error');
    toast(e instanceof ApiError ? e.message : 'Что-то пошло не так');
    if (e instanceof ApiError && e.code !== 'network') void refresh();
  }
}

function setupSheet(): void {
  $('sheet-close').addEventListener('click', closeSheet);
  $('sheet').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const actBtn = t.closest<HTMLButtonElement>('[data-act]');
    const themeBtn = t.closest<HTMLButtonElement>('[data-theme]');
    const memBtn = t.closest<HTMLButtonElement>('[data-memory]');
    if (memBtn) return openMemory(memBtn.dataset.memory!);
    const navBtn = t.closest<HTMLButtonElement>('[data-nav]');
    if (navBtn && selected >= 0) return openSector((selected + Number(navBtn.dataset.nav) + SECTORS) % SECTORS);
    if (themeBtn && draft?.kind === 'custom') {
      draft.text = ($('custom-q') as HTMLTextAreaElement).value;
      draft.theme = themeBtn.dataset.theme!;
      return keepAnswer(renderSheet);
    }
    if (!actBtn) return;
    const a = actBtn.dataset.act;
    if (a === 'reroll') return keepAnswer(() => (pickBank(), renderSheet()));
    if (a === 'custom') return keepAnswer(() => ((draft = { kind: 'custom', text: '', theme: 'misc' }), renderSheet()));
    if (a === 'bank') return keepAnswer(() => (pickBank(), renderSheet()));
    if (a === 'edit-open') {
      editing = selected;
      renderSheet();
      const input = document.getElementById('answer') as HTMLInputElement | null;
      input?.focus();
      input?.select();
      return;
    }
    if (a === 'edit-cancel') {
      editing = -1;
      return renderSheet();
    }
    if (a === 'hide-q') return void hideDraftQuestion();
    if (a === 'capture' || a === 'answer' || a === 'guess' || a === 'edit') void doAction(a, actBtn);
  });
}

function confirmAsk(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (insideTelegram && tg?.isVersionAtLeast('6.2')) tg.showConfirm(text, (ok) => resolve(ok));
    else resolve(window.confirm(text));
  });
}

/** Убрать вопрос из общего банка: он пропадёт у обоих, вернуть можно в настройках. */
async function hideDraftQuestion(): Promise<void> {
  if (draft?.kind !== 'bank' || !world?.me || busy) return;
  const id = draft.id;
  const q = BANK.find((x) => x.id === id);
  if (!q || !(await confirmAsk(`Убрать вопрос «${questionText(q.text, world.me)}» из банка? Он пропадёт у вас обоих. Вернуть можно в настройках ⚙.`))) return;
  try {
    applyWorld((await act('bank', { bankId: id, hidden: true })).world);
    keepAnswer(() => (pickBank(), renderSheet()));
    toast('Вопрос убран из банка');
  } catch (e) {
    toast(e instanceof ApiError ? e.message : 'Не получилось');
  }
}

// Пока человек печатает, лист не трогаем; иначе перерисовываем, сохранив набранное.
function refreshSheetSafely(): void {
  const active = document.activeElement;
  if (active && $('sheet').contains(active) && /^(INPUT|TEXTAREA)$/.test(active.tagName)) return;
  if ($('sheet-body').querySelector('.memory')) return; // открыта карточка воспоминания
  const keep = ['answer', 'guess', 'custom-q'].map((id) => [id, (document.getElementById(id) as HTMLInputElement | null)?.value] as const);
  renderSheet();
  for (const [id, v] of keep) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && v !== undefined) el.value = v;
  }
}

// Перерисовка листа не должна стирать уже набранный ответ.
function keepAnswer(fn: () => void): void {
  const v = (document.getElementById('answer') as HTMLInputElement | null)?.value;
  fn();
  const input = document.getElementById('answer') as HTMLInputElement | null;
  if (input && v) input.value = v;
}

// ───────── воспоминания ─────────
function openMemory(id: string): void {
  if (!world) return;
  const m = memoriesOf(world).find((x) => x.id === id);
  if (!m) {
    if (!world.me) toast('Воспоминания видят только Аня и Денко');
    return;
  }
  selected = m.sector;
  editing = -1;
  planet.select(m.sector);
  const t = THEMES[m.theme as keyof typeof THEMES] ?? THEMES.misc;
  const date = new Date(m.at).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  $('sheet').hidden = false;
  $('sheet-body').innerHTML = `<div class="memory">
      <div class="memory__icon" aria-hidden="true">${t.emoji}</div>
      <p class="muted small">${t.label} · сектор №${m.sector + 1}</p>
      <p class="memory__q">${esc(questionText(m.question, m.about))}</p>
      <p class="memory__a">${answerWithMatch(m)}</p>
      <p class="muted small">Факт ${about(m.about)} · ${fem('угадал', m.guessedBy)} ${NAME[m.guessedBy]} · ${date}</p>
      ${memoryDetails(m)}
      <button type="button" class="ghost" data-act="back">← К сектору</button>
    </div>`;
  $('sheet').scrollTop = 0;
  $('sheet-body').querySelector('[data-act="back"]')?.addEventListener('click', () => openSector(m.sector), { once: true });
  setTab('world');
  centerOn(m.sector);
}

/** Ответ автора, где подошедший вариант выделен: «кот / <mark>котик</mark> / котёнок». */
function answerWithMatch(m: Memory): string {
  const parts = m.answer.split('/').map((p) => p.trim()).filter(Boolean);
  if (!m.matched || parts.length < 2) return esc(m.answer);
  let done = false;
  return parts
    .map((p) => {
      if (done || p !== m.matched) return esc(p);
      done = true;
      return `<mark>${esc(p)}</mark>`;
    })
    .join(' <span class="muted">/</span> ');
}

/** Как угадали: попытка, вариант, опечатка и все промахи до этого. */
function memoryDetails(m: Memory): string {
  if (!m.tries) return '';
  // больше трёх попыток — значит, между заходами была пауза на сутки
  const rows: string[] = [`<li><span>Угадано</span><b>${esc(fromTry(m.tries))}${m.tries > (world?.limits.attempts ?? 3) ? ', после паузы' : ''}</b></li>`];
  if (m.variants && m.variants > 1) rows.push(`<li><span>Вариантов в ответе</span><b>${m.variants}${m.matched ? ` · подошёл «${esc(m.matched)}»` : ''}</b></li>`);
  if (m.guess && m.matched && m.guess.trim().toLowerCase() !== m.matched.trim().toLowerCase()) {
    rows.push(`<li><span>Написано</span><b>«${esc(m.guess)}»${normalizeLoose(m.guess) === normalizeLoose(m.matched) ? '' : sameForms(normalizeLoose(m.guess), normalizeLoose(m.matched)) ? ' — другая форма слова' : ' — опечатку простили'}</b></li>`);
  }
  rows.push(`<li><span>Мимо</span><b>${m.wrong?.length ? tags(m.wrong) : 'ни одного промаха ✨'}</b></li>`);
  return `<ul class="memory__how">${rows.join('')}</ul>`;
}

// Та же нормализация, что на сервере: регистр, ё/е, знаки и пробелы не важны.
const normalizeLoose = (t: string) => t.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Сколько вариантов ответа через «/». */
const variantCount = (raw: string | null | undefined) => new Set(String(raw ?? '').split('/').map(normalizeLoose).filter(Boolean)).size;

const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10, dd = n % 100;
  return d === 1 && dd !== 11 ? one : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
};

const albumDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
const searchText = (text: string) => text.toLowerCase().replace(/ё/g, 'е').trim();
let albumMarkup = '';

function renderAlbum(): void {
  if (!world) return;
  const el = $('album');
  const q = searchText(($('album-search') as HTMLInputElement).value);
  const theme = ($('album-theme') as HTMLSelectElement).value;
  const number = /^[№#]?\s*\d+$/.test(q) ? parseSectorQuery(q) : null;
  const all = memoriesOf(world);
  const list = all.filter((m) => {
    if (albumFilter !== 'all' && m.about !== albumFilter) return false;
    if (theme && m.theme !== theme) return false;
    if (!q || m.sector === number) return true;
    return searchText(questionText(m.question, m.about) + ' ' + m.answer).includes(q);
  }).sort((a, b) => b.at - a.at);
  $('album-count').textContent = !world.me ? '' : list.length === all.length ? String(all.length) : `${list.length} из ${all.length}`;
  const empty = !world.me ? 'Альбом видят только Аня и Денко.' : all.length
    ? 'Ничего не нашлось. Попробуй другую тему или запрос.'
    : 'Угадай первый факт в секторе, и он появится здесь.';
  const markup = list.map((m) => {
    const t = THEMES[m.theme as keyof typeof THEMES] ?? THEMES.misc;
    return `<li><details data-id="${esc(m.id)}" class="fact fact--${m.about}">
      <summary>
        <span class="fact-meta"><span>${t.emoji} ${t.label}</span>${about(m.about)} · №${m.sector + 1}</span>
        <span class="album__q">${esc(questionText(m.question, m.about))}</span>
        <b class="album__a">${answerWithMatch(m)}</b>
        <span class="fact-foot">${Number.isFinite(new Date(m.at).getTime()) ? albumDate.format(m.at) : 'Без даты'}<span>Подробнее</span></span>
      </summary>
      ${memoryDetails(m)}
      <button type="button" class="ghost" data-sector="${m.sector}">К сектору №${m.sector + 1} →</button>
    </details></li>`;
  }).join('') || `<li class="empty">${empty}</li>`;
  if (markup === albumMarkup) return;
  albumMarkup = markup;
  const opened = new Set(Array.from(el.querySelectorAll('details[open]'), (d) => d.getAttribute('data-id')));
  el.innerHTML = markup;
  for (const d of el.querySelectorAll('details')) d.open = opened.has(d.dataset.id!);
}

/** Номер сектора из строки поиска: «12», «№12», « 12 » → 11; пусто — null; не сектор — NaN. */
function parseSectorQuery(q: string): number | null {
  const t = q.replace(/[№#\s]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 && n <= SECTORS ? n - 1 : NaN;
}

function renderNews(): void {
  const el = $('news');
  const find = $('news-find');
  const search = $<HTMLInputElement>('news-q');
  search.closest('label')!.hidden = !world?.me;
  if (!world?.me) {
    find.innerHTML = '';
    el.innerHTML = `<li class="empty">Журнал видят только Аня и Денко.</li>`;
    return;
  }
  const id = parseSectorQuery(search.value);
  const fmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  let list = [...world.news].reverse();
  if (id === null) find.innerHTML = '';
  else if (Number.isNaN(id)) find.innerHTML = `<p class="muted small">Секторов всего ${SECTORS}: введи число от 1 до ${SECTORS}.</p>`;
  else {
    list = list.filter((n) => n.sector === id);
    const s = world.sectors[id];
    const who = s.owner ? NAME[s.owner] : 'ничей';
    find.innerHTML = `<button type="button" class="cta cta--inline cta--wide" data-goto="${id}">🪐 Показать сектор №${id + 1} на планете</button>
      <p class="muted small">Сейчас: ${who}${s.memories.length ? ` · воспоминаний: ${s.memories.length}` : ''}</p>`;
  }
  el.innerHTML = list.length
    ? list
        .map((n) => {
          const go = Number.isInteger(n.sector)
            ? `<button type="button" class="goto" data-goto="${n.sector}" aria-label="Перейти к сектору №${n.sector! + 1}">№${n.sector! + 1} →</button>`
            : '';
          return `<li><span><time>${fmt.format(n.at)}</time> ${esc(n.text)}</span>${go}</li>`;
        })
        .join('')
    : id !== null && !Number.isNaN(id)
      ? `<li class="empty">Про сектор №${id + 1} новостей пока нет.</li>`
      : `<li class="empty">Пока тихо: планета ждёт первых захватов.</li>`;
  el.querySelectorAll<HTMLElement>('button').forEach(fx.pressable);
  find.querySelectorAll<HTMLElement>('button').forEach(fx.pressable);
}

/** Из журнала — к сектору на планете. */
function goToSector(id: number): void {
  if (!(id >= 0 && id < SECTORS)) return;
  ($('news-q') as HTMLInputElement).blur();
  setTab('world');
  $('hint').hidden = true;
  openSector(id);
}

// ───────── вкладки, режимы, настройки ─────────
function setTab(t: typeof tab): void {
  tab = t;
  document.querySelectorAll<HTMLButtonElement>('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  $('panel-album').hidden = t !== 'album';
  $('panel-hearts').hidden = t !== 'hearts';
  document.body.dataset.tab = t;
  heartsVisible(t === 'hearts');
  if (t === 'album') renderAlbum();
  if (t === 'hearts') renderNews();
}

// ───────── «Планета» / «Тесты» ─────────
const tests = setupTests({
  world: () => world,
  async act(action: Action, body: object): Promise<boolean> {
    try {
      applyWorld((await act(action, body)).world);
      return true;
    } catch (e) {
      haptic('error');
      toast(e instanceof ApiError ? e.message : 'Что-то пошло не так');
      if (e instanceof ApiError && e.code !== 'network') void refresh();
      return false;
    }
  },
  toast,
  haptic,
  rendered: () => planet.pause('typing', isTyping()),
  changed: () => renderBadge(),
});

function setScreen(m: typeof screenMode): void {
  screenMode = m;
  document.querySelectorAll<HTMLButtonElement>('#modes [data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
  document.body.dataset.screen = m;
  closeModeMenu();
  if (m === 'tests') {
    if (tab !== 'world') setTab('world');
    closeSheet();
    $('hint').hidden = true;
    tests.open();
  } else {
    tests.close();
  }
  // Экран тестов закрывает планету целиком: пока он открыт, она не рисуется.
  planet.pause('tests', m === 'tests');
}

function setPlanetLook(v: PlanetLook): void {
  planetLook = v;
  localStorage.setItem('pwPlanetLook', v);
  planet.setMode(v);
  $('mode-menu').querySelectorAll<HTMLElement>('[data-view]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.view === v)));
}

function openModeMenu(): void {
  const menu = $('mode-menu');
  const btn = document.querySelector<HTMLElement>('#modes [data-mode="planet"]')!;
  const r = btn.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(innerWidth - 200, r.left))}px`;
  menu.style.top = `${r.bottom + 8}px`;
  menu.hidden = false;
  haptic('light');
}

function closeModeMenu(): void {
  $('mode-menu').hidden = true;
}

/**
 * Кнопка «Планета»: из тестов — вернуться к планете; долгое нажатие (или нажатие, когда планета уже на экране) —
 * меню «С секторами / Без секторов».
 */
function setupModes(): void {
  const planetBtn = document.querySelector<HTMLButtonElement>('#modes [data-mode="planet"]')!;
  const testsBtn = document.querySelector<HTMLButtonElement>('#modes [data-mode="tests"]')!;
  [planetBtn, testsBtn].forEach(fx.pressable);
  let timer = 0;
  let longPressed = false;
  const cancel = () => clearTimeout(timer);
  planetBtn.addEventListener('pointerdown', () => {
    longPressed = false;
    cancel();
    timer = window.setTimeout(() => {
      longPressed = true;
      if (screenMode !== 'planet') setScreen('planet');
      openModeMenu();
    }, 450);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => planetBtn.addEventListener(ev, cancel));
  planetBtn.addEventListener('contextmenu', (e) => e.preventDefault()); // долгое нажатие не должно звать меню браузера
  planetBtn.addEventListener('click', () => {
    if (longPressed) return void (longPressed = false);
    if (screenMode !== 'planet') return setScreen('planet');
    if ($('mode-menu').hidden) openModeMenu();
    else closeModeMenu();
  });
  testsBtn.addEventListener('click', () => (screenMode === 'tests' ? tests.home() : setScreen('tests')));
  $('mode-menu').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-view]');
    if (!b) return;
    setPlanetLook(b.dataset.view as PlanetLook);
    closeModeMenu();
  });
  $('mode-menu').querySelectorAll<HTMLElement>('button').forEach(fx.pressable);
  // нажатие мимо меню закрывает его
  document.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (!$('mode-menu').hidden && !t.closest('#mode-menu') && !t.closest('#modes')) closeModeMenu();
  });
  setPlanetLook(planetLook);
  setScreen('planet');
}

const STYLE_LABEL = Object.fromEntries(STYLES);
const QUALITY_LABEL: Record<QualityName, string> = { high: 'Высокий', low: 'Низкий' };

function renderSettings(): void {
  const el = $('settings-body');
  const me = world?.me;
  let html = '';
  if (me && world) {
    const p = lookDraft ?? world.players[me];
    html += `<p class="muted small">Так выглядят твои сектора на планете. Карта поменяется, когда нажмёшь «Готово».</p>
      <div class="look-preview" id="look-preview" style="--c:${p.color}" data-style="${p.style}">
        <span class="look-preview__hex" aria-hidden="true"></span>
        <span><b>${NAME[me]}</b><small class="muted" id="look-preview-text">${STYLE_LABEL[p.style] ?? ''} · ${p.color}</small></span>
      </div>
      <h3 class="panel__sub">Цвет</h3><div class="swatches">${SWATCHES.map((c) => `<button type="button" class="swatch ${c === p.color ? 'is-on' : ''}" style="--c:${c}" data-color="${c}" aria-label="Цвет ${c}" aria-pressed="${c === p.color}"></button>`).join('')}
      <label class="swatch swatch--custom ${SWATCHES.includes(p.color) ? '' : 'is-on'}" aria-label="Свой цвет"><input type="color" id="color-custom" value="${p.color}" /></label></div>
      <h3 class="panel__sub">Стиль территории</h3><div class="chips">${STYLES.map(([k, label]) => `<button type="button" class="pill ${k === p.style ? 'is-on' : ''}" data-style="${k}" aria-pressed="${k === p.style}">${label}</button>`).join('')}</div>`;
    const hidden = world.hiddenBankIds ?? [];
    if (hidden.length) {
      html += `<h3 class="panel__sub">Убрано из банка вопросов: ${hidden.length}</h3><ul class="hidden-q">${hidden
        .map((id) => BANK.find((q) => q.id === id))
        .filter((q) => q)
        .map((q) => `<li><span>${esc(questionText(q!.text, me))}</span><button type="button" class="ghost ghost--sm" data-unhide="${q!.id}">Вернуть</button></li>`)
        .join('')}</ul>`;
    }
  } else {
    html += `<p class="muted">Настройки доступны Ане и Денко.</p>`;
  }
  // Вид планеты — у каждого на своём устройстве, сохраняется сразу (без «Готово»): это не общая карта.
  const q = planet.quality.name;
  const auto = planet.autoRotate;
  html += `<h3 class="panel__sub">Планета на этом устройстве</h3>
    <div class="chips"><button type="button" class="pill ${auto ? 'is-on' : ''}" data-rotate="1" aria-pressed="${auto}">Авто-вращение</button></div>
    <h3 class="panel__sub">Внешний вид</h3>
    <div class="chips">${(Object.keys(QUALITY_LABEL) as QualityName[]).map((k) => `<button type="button" class="pill ${k === q ? 'is-on' : ''}" data-quality="${k}" aria-pressed="${k === q}">${QUALITY_LABEL[k]}</button>`).join('')}</div>
    <p class="muted small">«Высокий» — животные, птицы, погода и живая вода. «Низкий» — проще и спокойнее: для слабого телефона или если он греется.</p>`;
  if (!insideTelegram) {
    // Только для отладки в обычном браузере: выбрать игрока и время.
    const as = devAs();
    html += `<h3 class="panel__sub">Отладка (вне Telegram)</h3>
      <div class="chips">${[['pupu', NAME.pupu], ['denko', 'Денко'], ['guest', 'Гость']].map(([k, l]) => `<button type="button" class="pill ${as === k ? 'is-on' : ''}" data-as="${k}">${l}</button>`).join('')}</div>
      <label class="field"><span>Час: <b id="hour-val">${hourOverride === null ? 'сейчас' : hourOverride.toFixed(2)}</b></span>
      <input type="range" id="hour" min="0" max="24" step="0.05" value="${hourOverride ?? hourIn(me ? TIMEZONES[me] : undefined)}" /></label>
      <button type="button" class="ghost" data-act="hour-now">Вернуть реальное время</button>`;
  }
  el.innerHTML = html;
  el.querySelectorAll<HTMLElement>('button').forEach(fx.pressable);
}

/** Обновить в настройках только выделение и образец — без перерисовки, чтобы не закрыть открытую палитру. */
function showLookDraft(): void {
  if (!lookDraft) return;
  const { color, style } = lookDraft;
  const el = $('settings-body');
  const preview = document.getElementById('look-preview');
  if (preview) {
    preview.style.setProperty('--c', color);
    preview.dataset.style = style;
    $('look-preview-text').textContent = `${STYLE_LABEL[style] ?? ''} · ${color}`;
  }
  el.querySelectorAll<HTMLElement>('[data-color]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.color === color);
    b.setAttribute('aria-pressed', String(b.dataset.color === color));
  });
  el.querySelector('.swatch--custom')?.classList.toggle('is-on', !SWATCHES.includes(color));
  el.querySelectorAll<HTMLElement>('[data-style]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.style === style);
    b.setAttribute('aria-pressed', String(b.dataset.style === style));
  });
}

function draftFromWorld(): typeof lookDraft {
  const me = world?.me;
  return me && world ? { color: world.players[me].color, style: world.players[me].style } : null;
}

function closeSettings(): void {
  lookDraft = null;
  $('panel-settings').hidden = true;
}

/** «Готово»: сохранить черновик стиля одним запросом и только тогда перекрасить карту. */
async function applyLookDraft(btn: HTMLButtonElement): Promise<void> {
  const me = world?.me;
  if (!me || !world || !lookDraft) return closeSettings();
  const cur = world.players[me];
  const change: { color?: string; style?: string } = {};
  if (lookDraft.color !== cur.color) change.color = lookDraft.color;
  if (lookDraft.style !== cur.style) change.style = lookDraft.style;
  if (!Object.keys(change).length) return closeSettings();
  btn.disabled = true;
  try {
    applyWorld((await act('look', change)).world);
    closeSettings();
    haptic('success');
  } catch (e) {
    toast(e instanceof ApiError ? e.message : 'Не сохранилось');
  } finally {
    btn.disabled = false;
  }
}

function setupSettings(): void {
  $('open-settings').addEventListener('click', () => {
    lookDraft = draftFromWorld();
    renderSettings();
    $('panel-settings').hidden = false;
  });
  $('settings-close').addEventListener('click', (e) => void applyLookDraft(e.currentTarget as HTMLButtonElement));
  $('settings-cancel').addEventListener('click', closeSettings);
  const body = $('settings-body');
  body.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-color],[data-style],[data-as],[data-act],[data-unhide],[data-rotate],[data-quality]');
    if (!t) return;
    if (t.dataset.rotate) {
      planet.setAutoRotate(!planet.autoRotate);
      t.classList.toggle('is-on', planet.autoRotate);
      t.setAttribute('aria-pressed', String(planet.autoRotate));
    }
    if (t.dataset.quality) {
      const v = t.dataset.quality as QualityName;
      if (v === planet.quality.name) return;
      saveChoice(v);
      // мир пересобирается под новый пресет (размеры карт, бюджет патчей) — проще и надёжнее перезапуском
      toast('Перезапускаю планету…');
      setTimeout(() => location.reload(), 350);
      return;
    }
    if (t.dataset.color && lookDraft) {
      lookDraft.color = t.dataset.color;
      showLookDraft();
    }
    if (t.dataset.style && lookDraft) {
      lookDraft.style = t.dataset.style;
      showLookDraft();
    }
    if (t.dataset.unhide) {
      const id = t.dataset.unhide;
      void act('bank', { bankId: id, hidden: false })
        .then((r) => {
          applyWorld(r.world);
          renderSettings();
          toast('Вопрос вернулся в банк');
        })
        .catch((err) => toast(err instanceof ApiError ? err.message : 'Не получилось'));
    }
    if (t.dataset.as) {
      setDevAs(t.dataset.as);
      promptedPending = false;
      closeSheet();
      void refresh().then(() => {
        lookDraft = draftFromWorld();
        renderSettings();
      });
    }
    if (t.dataset.act === 'hour-now') {
      hourOverride = null;
      updateSky();
      renderSettings();
    }
  });
  // Палитру можно крутить сколько угодно: меняется только образец, карта — по «Готово».
  body.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.id === 'color-custom' && lookDraft && /^#[0-9a-f]{6}$/i.test(t.value)) {
      lookDraft.color = t.value.toLowerCase();
      showLookDraft();
      return;
    }
    if (t.id !== 'hour') return;
    hourOverride = Number(t.value);
    $('hour-val').textContent = hourOverride.toFixed(2);
    updateSky();
  });
}

let toastTimer = 0;
function toast(text: string): void {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 3200);
}

function setupChrome(): void {
  document.querySelectorAll<HTMLButtonElement>('.tabs [data-tab]').forEach((b) => {
    fx.pressable(b);
    b.addEventListener('click', () => {
      if (screenMode === 'tests') setScreen('planet'); // нижние вкладки — разделы планеты
      setTab(b.dataset.tab as typeof tab);
    });
  });
  setupModes();
  $('album-filter').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-f]');
    if (!b) return;
    albumFilter = b.dataset.f as typeof albumFilter;
    $('album-filter').querySelectorAll('.pill').forEach((x) => {
      x.classList.toggle('is-on', x === b);
      x.setAttribute('aria-pressed', String(x === b));
    });
    $('album').scrollTop = 0;
    renderAlbum();
  });
  const theme = $('album-theme') as HTMLSelectElement;
  for (const [key, t] of Object.entries(THEMES)) theme.add(new Option(t.emoji + ' ' + t.label, key));
  const filterAlbum = () => {
    $('album').scrollTop = 0;
    renderAlbum();
  };
  theme.addEventListener('change', filterAlbum);
  $('album-search').addEventListener('input', filterAlbum);
  $('album').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sector]');
    if (b) goToSector(Number(b.dataset.sector));
  });
  for (const [id, k] of [['zoom-in', 0.82], ['zoom-out', 1.22]] as const) {
    fx.pressable($(id));
    $(id).addEventListener('click', () => planet.zoomBy(k));
  }
  [$('open-settings'), $('settings-close'), $('settings-cancel')].forEach(fx.pressable);
  $('panel-hearts').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-goto]');
    if (b) goToSector(Number(b.dataset.goto));
  });
  $('news-q').addEventListener('input', renderNews);
  $('news-q').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const id = parseSectorQuery(($('news-q') as HTMLInputElement).value);
    if (id !== null && !Number.isNaN(id)) goToSector(id);
  });
  planet.onPickCell = (id) => {
    if (screenMode !== 'planet') return; // экран тестов закрывает планету — касания по краям не в счёт
    if (tab !== 'world') setTab('world');
    closeModeMenu();
    $('hint').hidden = true;
    openSector(id);
  };

}

// Телефон вернул WebGL свёрнутому приложению: планету надо пересобрать перезапуском страницы. Но если человек
// что-то набирает, ждём, пока допишет: остальной интерфейс работает и без планеты.
planet.onRestored = () => {
  const fields = document.querySelectorAll<HTMLInputElement>('#sheet:not([hidden]) :is(input, textarea), #panel-tests:not([hidden]) :is(input, textarea)');
  if (busy || isTyping() || [...fields].some((f) => f.value.trim())) return void setTimeout(planet.onRestored, 1500);
  location.reload();
};

// ───────── старт ─────────
setupTelegram();
setupStage();
setupChrome();
setupSheet();
setupSettings();
setupHearts({
  me: () => world?.me ?? null,
  colors: () => (world ? { pupu: world.players.pupu.color, denko: world.players.denko.color } : null),
  lite: () => planet.quality.name === 'low',
  toast,
});
// Кнопка «Зажать сердечко» в сообщении бота открывает сразу «Сердечки»: в личке — адрес с ?tab=hearts,
// по ссылке t.me/…?startapp=hearts — параметр запуска.
const openHearts = new URLSearchParams(location.search).get('tab') === 'hearts' || tg?.initDataUnsafe?.start_param === 'hearts';
setTab(openHearts ? 'hearts' : 'world');
updateSky();
setInterval(tickTime, 15_000);
void refresh().then(() => {
  if (!localStorage.getItem('hintSeen')) {
    $('hint').textContent = world?.me ? 'Крути планету пальцем, щипком отдаляй. Коснись сектора, чтобы захватить его.' : 'Крути планету пальцем, щипком отдаляй.';
    $('hint').hidden = false;
    localStorage.setItem('hintSeen', '1');
    setTimeout(() => ($('hint').hidden = true), 7000);
  }
});
// Ходы второго игрока: живой канал сообщает о каждом ходе сразу (номер хода rev), и мы забираем вид мира.
// Редкий опрос остаётся запасным путём — на случай, если канал прервался.
let liveRev = -1;
let revTimer = 0;
const refreshSoon = () => {
  clearTimeout(revTimer);
  revTimer = window.setTimeout(() => (busy ? refreshSoon() : void refresh()), busy ? 500 : 0);
};
onLive((s) => {
  if (s.rev === liveRev) return;
  const first = liveRev < 0;
  liveRev = s.rev;
  if (!first) refreshSoon();
});
setupLive();
setInterval(() => {
  if (document.visibilityState === 'visible' && !busy) void refresh();
}, 8000);
// Отладка в обычном браузере: доступ к сцене из консоли (window.__pw.planet.flyTo(5)).
if (!insideTelegram) (window as unknown as { __pw: object }).__pw = { planet, openSector, refresh, setScreen };
// Обложка для сообщения «Отправить в чат» (public/share.jpg): ?poster прячет интерфейс и показывает название.
// Пересобрать: npm start, затем `web shot "http://localhost:8080/?hour=16.4&poster" --sizes 1280x720 --wait 3000`.
if (!insideTelegram && new URLSearchParams(location.search).has('poster')) {
  document.body.classList.add('poster');
  planet.posterFrame();
  document.body.insertAdjacentHTML('beforeend', '<div class="poster-title"><h1>PurpuWorld</h1><p>планета для двоих</p></div>');
}
