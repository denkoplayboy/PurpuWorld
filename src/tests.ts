// Экран «Тесты» (кнопка в переключателе вверху): «Битва умов» (iq.ts), «Мы» — насколько вы похожи, «Дилеммы» — поиск
// компромисса, и игра «Кто из нас?». Вопросы и подсчёт — shared/tests.mjs, правила и что кому видно — shared/game.mjs.
import {
  COMPAT, COMPAT_BY_ID, DIMENSIONS, DILEMMAS, DILEMMA_BY_ID, compatResults, personal, valueLabel, verdict, pickLabel, similarity,
  MAX_WHY, MAX_PROPOSAL, MAX_OWN, SCALE_MAX, WHO_BY_ID, WHO_CATS, whoOutcome, whoStats,
} from '../shared/tests.mjs';
import type { Action, DilemmaPick, DilemmaView, Player, TestValue, TestsView, WhoRecord, WhoStats, WhoStatsRow, WhoView, WorldView } from './api';
import { pressable, whoReveal } from './fx';
import { setupIq } from './iq';
import { NAMES, named } from '../shared/names.mjs';

interface CompatQ {
  id: string;
  dim: keyof typeof DIMENSIONS;
  type: 'scale' | 'choice' | 'multi' | 'rank' | 'who';
  text: string;
  lo?: string;
  hi?: string;
  mid?: string;
  options?: string[];
  max?: number;
  guess?: boolean;
}
interface Dilemma {
  id: string;
  emoji: string;
  title: string;
  text: string;
  options: string[];
  ideas: string[];
}
const QS = COMPAT as unknown as CompatQ[];
const QBY = COMPAT_BY_ID as unknown as Map<string, CompatQ>;
const DS = DILEMMAS as unknown as Dilemma[];
const DBY = DILEMMA_BY_ID as unknown as Map<string, Dilemma>;
interface WhoQ {
  id: string;
  cat: keyof typeof WHO_CATS;
  tone: string;
  text: string;
}
const WBY = WHO_BY_ID as unknown as Map<string, WhoQ>;
const stats = whoStats as unknown as (records: WhoRecord[]) => WhoStats;
const outcome = whoOutcome as unknown as (r: { pupu: Player; denko: Player }) => 'same' | 'mutual' | 'self';
const NAME: Record<Player, string> = NAMES;
// Результаты показываем, когда общих ответов хватает, чтобы проценты что-то значили.
const MIN_FOR_RESULTS = 10;

export interface TestsHost {
  world(): WorldView | null;
  /** Ход на сервере; вид мира обновит сам хост. false — не получилось (тост уже показан). */
  act(action: Action, body: object): Promise<boolean>;
  toast(text: string): void;
  haptic(k: 'success' | 'error' | 'light'): void;
  /** Экран перерисован: поле ввода могло исчезнуть вместе с фокусом. */
  rendered(): void;
  /** Сменился экран — пересчитать число на кнопке «Тесты». */
  changed(): void;
}

type Screen =
  | { kind: 'home' }
  | { kind: 'q'; id: string }
  | { kind: 'results' }
  | { kind: 'dilemmas' }
  | { kind: 'd'; id: string }
  | { kind: 'iq' }
  | { kind: 'iqr'; id: string }
  | { kind: 'who' }
  | { kind: 'who-stats'; scope: 'game' | 'all' };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
const other = (p: Player): Player => (p === 'pupu' ? 'denko' : 'pupu');
const fem = (stem: string, p: Player) => (p === 'pupu' ? `${stem}а` : stem);

export function setupTests(host: TestsHost) {
  const panel = document.getElementById('panel-tests')!;
  const body = document.getElementById('tests-body')!;
  let screen: Screen = { kind: 'home' };
  // Черновики: ответ на открытый вопрос, выбор в дилемме, набранные тексты.
  let draft: { id: string; value: TestValue | null; guess: TestValue | null } | null = null;
  // Черновик выбора у каждой дилеммы свой: листание ‹ › не стирает набранное.
  type Pick = { id: string; option: number | null; own: string; why: string };
  const picks = new Map<string, Pick>();
  const texts: Record<string, string> = {};
  let busy = false;
  let shownAt: number | undefined;
  let stale = false;
  // «Кто из нас?»: результат, который уже показали с анимацией (повторная отрисовка её не повторяет).
  let revealed = 0;
  let revealFx: { kind: 'same' | 'mutual' | 'self'; a: string; b: string } | null = null;

  const view = (): { me: Player; t: TestsView } | null => {
    const w = host.world();
    return w?.me && w.tests ? { me: w.me, t: w.tests } : null;
  };

  const iq = setupIq({ world: host.world, run: (a, b) => run(a, b), render: () => render(), toast: host.toast, haptic: host.haptic }, body);

  // ───────── «Мы» ─────────
  const nextOpen = (t: TestsView, after = -1): CompatQ | undefined => {
    const n = QS.length;
    for (let k = 1; k <= n; k++) {
      const q = QS[(after + k + n) % n];
      if (!(q.id in t.compat.mine)) return q;
    }
    return undefined;
  };

  function homeHtml(me: Player, t: TestsView): string {
    const rival = other(me);
    const c = t.compat;
    const mine = Object.keys(c.mine).length;
    const common = Object.keys(c.theirs).length;
    const total = QS.length;
    const res = common >= MIN_FOR_RESULTS ? compatResults(c) : null;
    const go = nextOpen(t);
    const ds = DS.map((d) => dilemmaState(me, t.dilemmas[d.id]));
    const agreed = ds.filter((s) => s.key === 'done').length;
    const waiting = ds.filter((s) => s.attention).length;
    return `${iq.cardHtml(me, t)}<div class="test-card">
        <div class="test-card__head"><span class="test-card__icon" aria-hidden="true">💞</span>
          <div><h3>Мы</h3><p class="muted small">Насколько вы похожи: ${total} вопросов о жизни, привычках, ссорах, деньгах и мечтах. Ответы ${named(rival, 'gen')} откроются там, где ответишь ты.</p></div></div>
        <div class="bars">${bar(`Ты`, mine / total, `${mine} из ${total}`)}${bar(NAME[rival], c.theirCount / total, `${c.theirCount} из ${total}`)}</div>
        ${res ? `<p class="test-card__score"><b>${pct(res.overall)}</b> сходства <span class="muted small">· по ${res.count} общим ответам${res.count < total ? ', пока не всё' : ''}</span></p>` : ''}
        <div class="row">
          ${go ? `<button type="button" class="cta cta--inline" data-go="${go.id}">${mine ? 'Продолжить' : 'Начать'}</button>` : ''}
          ${res ? `<button type="button" class="${go ? 'ghost' : 'cta cta--inline'}" data-screen="results">Результаты</button>` : common ? `<span class="muted small">Результаты — когда у вас будет ${MIN_FOR_RESULTS} общих ответов (сейчас ${common}).</span>` : ''}
          ${!go ? `<button type="button" class="ghost" data-go="${QS[0].id}">Мои ответы</button>` : ''}
        </div>
      </div>
      <div class="test-card">
        <div class="test-card__head"><span class="test-card__icon" aria-hidden="true">⚖️</span>
          <div><h3>Дилеммы</h3><p class="muted small">Сложный выбор и неудобные ситуации. Каждый выбирает тайно. Совпали — договорились, нет — ищете компромисс, пока не найдёте.</p></div></div>
        <div class="bars">${bar('Договорились', agreed / DS.length, `${agreed} из ${DS.length}`)}</div>
        <div class="row"><button type="button" class="cta cta--inline" data-screen="dilemmas">Открыть${waiting ? ` · ждут тебя: ${waiting}` : ''}</button></div>
      </div>
      ${whoCardHtml(me, t.who)}`;
  }

  function bar(label: string, x: number, note: string, color = ''): string {
    const fill = color ? `;background:linear-gradient(90deg,${color},${color}) 0 0/calc(var(--x)*100%) 100% no-repeat,rgba(255,255,255,.12)` : '';
    return `<div class="bar"><span>${esc(label)}</span><i style="--x:${Math.max(0, Math.min(1, x)).toFixed(3)}${fill}"></i><small>${esc(note)}</small></div>`;
  }

  /** Поле ответа нужного типа. who — «кто из нас»; prefix отличает свой ответ от догадки о втором. */
  function inputHtml(q: CompatQ, me: Player, value: TestValue | null, prefix: 'v' | 'g', about: Player): string {
    const opt = (i: number) => esc(personal(q.options![i], about));
    switch (q.type) {
      case 'scale': {
        const dots = Array.from({ length: SCALE_MAX }, (_, i) => i + 1)
          .map((v) => `<button type="button" class="scale__dot ${value === v ? 'is-on' : ''}" data-${prefix}="${v}" aria-pressed="${value === v}" aria-label="${v} из ${SCALE_MAX}">${v}</button>`)
          .join('');
        return `<div class="scale"><div class="scale__dots">${dots}</div>
          <div class="scale__poles"><span>${esc(personal(q.lo!, about))}</span>${q.mid ? `<span>${esc(q.mid)}</span>` : ''}<span>${esc(personal(q.hi!, about))}</span></div></div>`;
      }
      case 'choice':
        return `<div class="options">${q.options!.map((_, i) => `<button type="button" class="option ${value === i ? 'is-on' : ''}" data-${prefix}="${i}" aria-pressed="${value === i}">${opt(i)}</button>`).join('')}</div>`;
      case 'multi': {
        const set = Array.isArray(value) ? (value as number[]) : [];
        return `<p class="muted small">Можно выбрать до ${q.max}: выбрано ${set.length}</p><div class="options">${q.options!
          .map((_, i) => `<button type="button" class="option option--check ${set.includes(i) ? 'is-on' : ''}" data-${prefix}="${i}" aria-pressed="${set.includes(i)}">${opt(i)}</button>`)
          .join('')}</div>`;
      }
      case 'rank': {
        const order = Array.isArray(value) ? (value as number[]) : [];
        return `<p class="muted small">Нажимай по порядку: первым — самое важное. Нажмёшь ещё раз — уберёшь.</p><div class="options">${q.options!
          .map((_, i) => {
            const k = order.indexOf(i);
            return `<button type="button" class="option option--rank ${k >= 0 ? 'is-on' : ''}" data-${prefix}="${i}"><i>${k >= 0 ? k + 1 : ''}</i>${opt(i)}</button>`;
          })
          .join('')}</div>`;
      }
      case 'who': {
        const rival = other(me);
        const items: [string, string][] = [[me, 'Я'], [rival, NAME[rival]], ['both', 'Оба одинаково']];
        return `<div class="options options--row">${items.map(([v, l]) => `<button type="button" class="option ${value === v ? 'is-on' : ''}" data-${prefix}="${v}" aria-pressed="${value === v}">${esc(l)}</button>`).join('')}</div>`;
      }
    }
  }

  /** Нажатие на вариант: новое значение черновика. */
  function tap(q: CompatQ, cur: TestValue | null, raw: string): TestValue | null {
    switch (q.type) {
      case 'scale':
      case 'choice':
        return Number(raw);
      case 'who':
        return raw as TestValue;
      case 'multi': {
        const i = Number(raw);
        const set = Array.isArray(cur) ? [...(cur as number[])] : [];
        const k = set.indexOf(i);
        if (k >= 0) set.splice(k, 1);
        else if (set.length < q.max!) set.push(i);
        else {
          host.toast(`Не больше ${q.max}: сними один из выбранных`);
          return cur;
        }
        return set.length ? set.sort((a, b) => a - b) : null;
      }
      case 'rank': {
        const i = Number(raw);
        const order = Array.isArray(cur) ? [...(cur as number[])] : [];
        const k = order.indexOf(i);
        if (k >= 0) order.splice(k, 1);
        else order.push(i);
        // последний вариант встаёт на место сам
        if (order.length === q.options!.length - 1) order.push(q.options!.findIndex((_, j) => !order.includes(j)));
        return order.length ? order : null;
      }
    }
  }

  const complete = (q: CompatQ, v: TestValue | null) =>
    v !== null && (q.type !== 'rank' || (Array.isArray(v) && v.length === q.options!.length));

  function questionHtml(me: Player, t: TestsView, id: string): string {
    const q = QBY.get(id)!;
    const rival = other(me);
    const c = t.compat;
    const idx = QS.indexOf(q);
    const dim = DIMENSIONS[q.dim];
    const answered = id in c.mine;
    const theirs = c.theirs[id];
    const locked = answered && theirs !== undefined;
    if (!draft || draft.id !== id) draft = { id, value: c.mine[id] ?? null, guess: c.myGuess[id] ?? null };
    const nav = `<button type="button" class="ghost back" data-screen="home">← Тесты</button>
      <div class="qnav">
        <button type="button" class="nav-arrow" data-go="${QS[(idx - 1 + QS.length) % QS.length].id}" aria-label="Предыдущий вопрос">‹</button>
        <span class="muted small">${idx + 1} из ${QS.length} · ${dim.emoji} ${esc(dim.label)}</span>
        <button type="button" class="nav-arrow" data-go="${QS[(idx + 1) % QS.length].id}" aria-label="Следующий вопрос">›</button></div>
      <div class="progress"><i style="--x:${(Object.keys(c.mine).length / QS.length).toFixed(3)}"></i></div>`;
    let html = `${nav}<p class="tq">${esc(personal(q.text, me))}</p>`;

    if (locked) {
      // Оба ответили: свои и чужие ответы рядом, и сразу видно, совпало ли.
      const sim = similarity(q, c.mine[id], theirs);
      const mark = sim === 1 ? '✨ Совпало' : sim >= 0.5 ? '≈ Близко' : '↔ По-разному';
      html += `<div class="pair">
          <div><span class="muted small">Ты</span><b>${esc(valueLabel(q, c.mine[id], me))}</b></div>
          <div><span class="muted small">${NAME[rival]}</span><b>${esc(valueLabel(q, theirs, rival))}</b></div></div>
        <p class="pair__mark">${mark}</p>`;
      if (q.guess) {
        const mg = c.myGuess[id];
        const tg = c.theirGuess[id];
        if (mg !== undefined) html += `<p class="muted small">Ты ${fem('думал', me)}, что ${NAME[rival]} ответит: «${esc(valueLabel(q, mg, rival))}» — ${guessMark(similarity(q, mg, theirs))}</p>`;
        if (tg !== undefined) html += `<p class="muted small">${NAME[rival]} ${fem('думал', rival)} о тебе: «${esc(valueLabel(q, tg, me))}» — ${guessMark(similarity(q, tg, c.mine[id]))}</p>`;
      }
      const next = nextOpen(t, idx);
      html += next
        ? `<button type="button" class="cta" data-go="${next.id}">Дальше</button>`
        : `<p class="muted small">Все вопросы отвечены.</p><button type="button" class="cta" data-screen="results">Результаты</button>`;
      return html;
    }

    html += inputHtml(q, me, draft.value, 'v', me);
    if (q.guess) {
      html += `<p class="tq tq--guess">А что ответит ${NAME[rival]}? <span class="muted small">— угадай</span></p>${inputHtml(q, me, draft.guess, 'g', rival)}`;
    }
    const ready = complete(q, draft.value) && (!q.guess || complete(q, draft.guess));
    const note = answered
      ? `Ответ сохранён. Поменять можно, пока не ${fem('ответил', rival)} ${NAME[rival]}.`
      : `Ответ ${named(rival, 'gen')} откроется здесь, когда ответите оба.`;
    html += `<p class="muted small">${note}</p>
      <button type="button" class="cta" data-save ${ready && !busy ? '' : 'disabled'}>${answered ? 'Сохранить' : 'Ответить'}</button>`;
    return html;
  }

  const guessMark = (s: number) => (s === 1 ? 'угадано ✨' : s >= 0.5 ? 'почти' : 'мимо');

  function resultsHtml(me: Player, t: TestsView): string {
    const rival = other(me);
    const r = compatResults(t.compat);
    if (r.count < MIN_FOR_RESULTS || r.overall === null) {
      return `<button type="button" class="ghost back" data-screen="home">← Тесты</button><p class="muted">Пока мало общих ответов: ${r.count} из ${MIN_FOR_RESULTS} нужных.</p>`;
    }
    const row = (id: string) => {
      const q = QBY.get(id)!;
      return `<li><p class="small">${DIMENSIONS[q.dim].emoji} ${esc(personal(q.text, me))}</p>
        <div class="pair pair--sm"><div><span class="muted small">Ты</span><b>${esc(valueLabel(q, t.compat.mine[id], me))}</b></div>
        <div><span class="muted small">${NAME[rival]}</span><b>${esc(valueLabel(q, t.compat.theirs[id], rival))}</b></div></div></li>`;
    };
    const weak = r.dims.filter((d) => d.score !== null && d.score < 0.6);
    const know = (k: { score: number | null; n: number }) => (k.n ? `${pct(k.score)} <span class="muted small">(${k.n} догадок)</span>` : '<span class="muted small">ещё нет догадок</span>');
    const partial = r.count < r.total;
    return `<button type="button" class="ghost back" data-screen="home">← Тесты</button>
      <div class="result-hero"><b>${pct(r.overall)}</b><span>сходства</span></div>
      <p class="center">${esc(verdict(r.overall))}</p>
      <p class="muted small center">Посчитано по ${r.count} вопросам, где ответили оба${partial ? ` (всего ${r.total} — с новыми ответами цифры поменяются)` : ''}. Совпадение — это не оценка: разные ответы бывают и у очень близких людей.</p>
      <h3 class="panel__sub">По сторонам жизни</h3>
      <div class="bars">${r.dims
        .slice()
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        .map((d) => bar(`${DIMENSIONS[d.dim as keyof typeof DIMENSIONS].emoji} ${DIMENSIONS[d.dim as keyof typeof DIMENSIONS].label}`, d.score ?? 0, pct(d.score)))
        .join('')}</div>
      <h3 class="panel__sub">Насколько вы знаете друг друга</h3>
      <p>Ты угадываешь ${named(rival, 'acc')}: <b>${know(r.iKnow)}</b><br>${NAME[rival]} угадывает тебя: <b>${know(r.theyKnow)}</b></p>
      ${r.alike.length ? `<h3 class="panel__sub">Где вы совпали</h3><ul class="qa-list">${r.alike.map(row).join('')}</ul>` : ''}
      ${r.differ.length ? `<h3 class="panel__sub">Где вы разные</h3><ul class="qa-list">${r.differ.map(row).join('')}</ul>` : ''}
      ${weak.length ? `<h3 class="panel__sub">О чём поговорить</h3><ul class="talk">${weak.map((d) => `<li>${DIMENSIONS[d.dim as keyof typeof DIMENSIONS].emoji} ${esc(DIMENSIONS[d.dim as keyof typeof DIMENSIONS].talk)}</li>`).join('')}</ul>` : ''}
      <details class="all-answers"><summary>Все ответы рядом</summary><ul class="qa-list">${QS.filter((q) => q.id in t.compat.theirs).map((q) => row(q.id)).join('')}</ul></details>`;
  }

  // ───────── «Дилеммы» ─────────
  /** Что сейчас с дилеммой для меня и ждёт ли она моего хода. */
  function dilemmaState(me: Player, st: DilemmaView | undefined): { key: string; label: string; attention: boolean } {
    const rival = other(me);
    if (!st || st.status === 'pick') {
      if (st?.mine) return { key: 'wait', label: `ждём ${named(rival, 'acc')}`, attention: false };
      if (st?.theirPicked) return { key: 'pick', label: `${NAME[rival]} ${fem('выбрал', rival)} — твоя очередь`, attention: true };
      return { key: 'new', label: 'новая', attention: false };
    }
    if (st.status === 'done') return { key: 'done', label: 'договорились ✓', attention: false };
    const last = st.proposals.at(-1);
    if (last && !last.reply) {
      return last.by === me ? { key: 'talk', label: `ждём ответа ${named(rival, 'gen')}`, attention: false } : { key: 'talk', label: 'предложение ждёт тебя', attention: true };
    }
    return { key: 'talk', label: 'ищете компромисс', attention: true };
  }

  function dilemmasHtml(me: Player, t: TestsView): string {
    return `<button type="button" class="ghost back" data-screen="home">← Тесты</button>
      <h3 class="panel__sub">Дилеммы</h3>
      <ul class="dlist">${DS.map((d) => {
        const s = dilemmaState(me, t.dilemmas[d.id]);
        return `<li><button type="button" class="dlist__item ${s.attention ? 'is-hot' : ''}" data-d="${d.id}">
          <span class="dlist__icon" aria-hidden="true">${d.emoji}</span>
          <span><b>${esc(d.title)}</b><small class="state state--${s.key}">${esc(s.label)}</small></span></button></li>`;
      }).join('')}</ul>`;
  }

  function pickBox(d: Dilemma, p: DilemmaPick, who: string, reader: Player): string {
    return `<div><span class="muted small">${esc(who)}</span><b>${esc(pickLabel(d, p, reader))}</b>${p.why ? `<em>«${esc(p.why)}»</em>` : ''}</div>`;
  }

  function dilemmaHtml(me: Player, t: TestsView, id: string): string {
    const d = DBY.get(id)!;
    const st = t.dilemmas[id];
    const rival = other(me);
    const idx = DS.indexOf(d);
    let html = `<div class="qnav">
        <button type="button" class="nav-arrow" data-d="${DS[(idx - 1 + DS.length) % DS.length].id}" aria-label="Предыдущая дилемма">‹</button>
        <button type="button" class="ghost ghost--sm" data-screen="dilemmas">Все дилеммы</button>
        <button type="button" class="nav-arrow" data-d="${DS[(idx + 1) % DS.length].id}" aria-label="Следующая дилемма">›</button></div>
      <div class="dilemma-head"><span aria-hidden="true">${d.emoji}</span><h3>${esc(d.title)}</h3></div>
      <p class="tq">${esc(personal(d.text, me))}</p>`;

    const status = st?.status ?? 'pick';
    if (status === 'pick' && (!st?.mine || picks.has(id))) {
      // тайный выбор
      const pick = picks.get(id) ?? { id, option: st?.mine?.option ?? null, own: st?.mine?.own ?? '', why: st?.mine?.why ?? '' };
      picks.set(id, pick);
      html += `<p class="muted small">${st?.theirPicked ? `${NAME[rival]} уже ${fem('выбрал', rival)}. Ты увидишь выбор, когда сделаешь свой.` : `${NAME[rival]} не увидит твой выбор, пока не выберет сам${rival === 'pupu' ? 'а' : ''}.`}</p>
        <div class="options">${d.options.map((o, i) => `<button type="button" class="option ${pick.option === i ? 'is-on' : ''}" data-opt="${i}" aria-pressed="${pick.option === i}">${esc(personal(o, me))}</button>`).join('')}
        <button type="button" class="option ${pick.option === -1 ? 'is-on' : ''}" data-opt="-1" aria-pressed="${pick.option === -1}">✏️ Свой вариант</button></div>
        ${pick.option === -1 ? `<label class="field"><span>Свой вариант</span><input id="t-own" maxlength="${MAX_OWN}" autocomplete="off" value="${esc(pick.own)}" placeholder="Как бы ты поступил${me === 'pupu' ? 'а' : ''}?" /></label>` : ''}
        <label class="field"><span>Почему? <small class="muted">— необязательно, ${NAME[rival]} увидит</small></span>
          <textarea id="t-why" rows="2" maxlength="${MAX_WHY}" placeholder="Пара слов о том, что для тебя здесь важно">${esc(pick.why)}</textarea></label>
        <div class="row row--end">${st?.mine ? `<button type="button" class="ghost" data-act="pick-cancel">Отмена</button>` : ''}
        <button type="button" class="cta cta--inline" data-act="pick" ${pick.option === null || busy ? 'disabled' : ''}>Выбрать тайно</button></div>`;
      return html;
    }
    if (status === 'pick' && st?.mine) {
      html += `<div class="pair pair--one">${pickBox(d, st.mine, 'Твой выбор', me)}</div>
        <p class="muted">Ждём ${named(rival, 'acc')}: когда ${rival === 'pupu' ? 'она' : 'он'} выберет, вы увидите выборы друг друга.</p>
        <button type="button" class="ghost" data-act="pick-edit">Изменить выбор</button>`;
      return html;
    }

    // оба выбрали
    const s = st!;
    html += `<div class="pair">${pickBox(d, s.mine!, 'Ты', me)}${pickBox(d, s.theirs!, NAME[rival], me)}</div>`;
    if (s.status === 'done' && s.result) {
      const r = s.result;
      const text = r.how === 'compromise' ? r.text! : pickLabel(d, { option: r.option ?? -1, own: r.own ?? '', why: '', at: 0 }, me);
      const agreedVerb = (p: Player) => (p === 'pupu' ? 'согласилась' : 'согласился');
      const how = r.how === 'same'
        ? 'Вы сразу выбрали одно и то же'
        : r.how === 'compromise'
          ? `${r.by === me ? 'Твоё предложение' : `Предложение ${named(r.by!, 'gen')}`}${s.proposals.length > 1 ? ` — нашли с ${s.proposals.length}-й попытки` : ''}`
          : r.by === me
            ? `Ты ${agreedVerb(me)} с выбором ${named(rival, 'gen')}`
            : `${NAME[r.by!]} ${agreedVerb(r.by!)} с твоим выбором`;
      html += `<div class="agreed"><span class="muted small">Договорились</span><b>${esc(text)}</b><small class="muted">${esc(how)}</small></div>`;
      html += historyHtml(me, s, true);
      html += `<button type="button" class="ghost" data-act="redo">Обсудить заново</button>`;
      return html;
    }

    // поиск компромисса
    html += `<p class="muted">Вы выбрали по-разному. Предлагайте варианты, пока оба не скажете «да».</p>`;
    html += historyHtml(me, s, false);
    const last = s.proposals.at(-1);
    // Отвечать будем именно на то предложение, которое сейчас на экране.
    shownAt = last && !last.reply && last.by !== me ? last.at : undefined;
    const pendingTheirs = last && !last.reply && last.by !== me;
    const pendingMine = last && !last.reply && last.by === me;
    if (pendingTheirs) {
      html += `<div class="row"><button type="button" class="cta cta--inline" data-act="accept">Да, договорились</button>
        <button type="button" class="ghost" data-act="decline">Нет</button></div>
        <label class="field"><span>Пояснение к «нет» <small class="muted">— необязательно</small></span>
          <input id="t-note" maxlength="${MAX_WHY}" autocomplete="off" value="${esc(texts[`note:${id}`] ?? '')}" placeholder="Что не так?" /></label>
        <p class="muted small">Или предложи своё — это будет встречное предложение:</p>`;
    } else if (pendingMine) {
      html += `<p class="muted small">Ждём, что ответит ${NAME[rival]}. Можно поправить своё предложение:</p>`;
    }
    html += `<label class="field"><span>${pendingMine ? 'Поправить предложение' : 'Твоё предложение'}</span>
        <textarea id="t-prop" rows="2" maxlength="${MAX_PROPOSAL}" placeholder="Как сделать, чтобы было хорошо обоим?">${esc(texts[`prop:${id}`] ?? '')}</textarea></label>
      <div class="chips">${d.ideas.map((x, i) => `<button type="button" class="pill pill--idea" data-idea="${i}">💡 ${esc(personal(x, me))}</button>`).join('')}</div>
      <div class="row row--end"><button type="button" class="ghost" data-act="yield">Согласиться с ${named(rival, 'ins')}</button>
      <button type="button" class="cta cta--inline" data-act="propose" ${busy ? 'disabled' : ''}>${pendingMine ? 'Поправить' : 'Предложить'}</button></div>`;
    return html;
  }

  function historyHtml(me: Player, s: DilemmaView, folded: boolean): string {
    if (!s.proposals.length) return '';
    const items = s.proposals
      .map((p) => {
        const reply = p.reply
          ? p.reply.ok
            ? '<small class="reply reply--ok">✓ да</small>'
            : `<small class="reply">${p.reply.counter ? '↩ встречное предложение' : '✗ нет'}${p.reply.note ? `: «${esc(p.reply.note)}»` : ''}</small>`
          : s.status === 'done'
            ? ''
            : '<small class="reply">ждёт ответа</small>';
        return `<li class="${p.by === me ? 'is-mine' : ''}"><span class="muted small">${p.by === me ? 'Ты' : NAME[p.by]}</span><p>${esc(p.text)}</p>${reply}</li>`;
      })
      .join('');
    const list = `<ul class="proposals">${items}</ul>`;
    return folded ? `<details class="all-answers"><summary>Как договаривались (${s.proposals.length})</summary>${list}</details>` : list;
  }


  // ───────── «Кто из нас?» ─────────
  const colorOf = (p: Player) => host.world()?.players[p].color ?? (p === 'pupu' ? '#a855f7' : '#39ff88');
  /** Ждёт ли игра меня: второй выбрал, а я нет, или открылся результат, который я ещё не видел. */
  const whoAttention = (w: WhoView) => Boolean((w.cur && w.cur.theirs && !w.cur.mine) || (w.last && w.last.n > w.seen));

  function whoCardHtml(me: Player, w: WhoView): string {
    const s = stats(w.log);
    const started = w.asked > 0 || w.log.length > 0;
    const hot = whoAttention(w);
    return `<div class="test-card">
        <div class="test-card__head"><span class="test-card__icon" aria-hidden="true">👉</span>
          <div><h3>Кто из нас?</h3><p class="muted small">Вопрос — и два имени. Каждый тайно выбирает, о ком он. Совпали — дайте пять, разошлись — есть о чём поспорить. ${w.total} вопросов, в одной игре без повторов.</p></div></div>
        <div class="bars">${bar(`Игра №${w.game}`, w.asked / w.total, `${w.log.length} из ${w.total}`)}</div>
        ${s.answered ? `<p class="test-card__score"><b>${pct(s.rate)}</b> совпадений <span class="muted small">· ${s.same} из ${s.answered} в этой игре</span></p>` : ''}
        <div class="row"><button type="button" class="cta cta--inline" data-screen="who">${started ? 'Продолжить' : 'Играть'}${hot ? ' · твой ход' : ''}</button>
          ${w.log.length || w.all.answered ? `<button type="button" class="ghost" data-screen="who-stats">Статистика</button>` : ''}</div>
      </div>`;
  }

  function whoMeta(w: WhoView, id: string, n: number, game = w.game): string {
    const cat = WHO_CATS[WBY.get(id)!.cat];
    return `<div class="who-meta"><span class="muted small">Игра №${game}${n ? ` · вопрос ${n} из ${w.total}` : ''}</span><span class="who-cat">${cat.emoji} ${esc(cat.label)}</span></div>
      <div class="progress"><i style="--x:${(n / w.total).toFixed(3)}"></i></div>`;
  }

  function whoHtml(me: Player, t: TestsView): string {
    const w = t.who;
    const head = `<button type="button" class="ghost back" data-screen="home">← Тесты</button>`;
    const unseen = w.last && w.last.n > w.seen ? w.last : null;
    if (unseen) return head + whoRevealHtml(me, w, unseen);
    if (w.cur) return head + whoAskHtml(me, w);
    if (w.asked >= w.total) {
      return `${head}<div class="who-empty"><p class="who-q">Вы прошли все ${w.total} вопросов игры №${w.game}! 🎉</p>
        <p class="muted small">Посмотрите итоги — а потом можно начать новую игру: вопросы пойдут заново.</p>
        <div class="row"><button type="button" class="cta cta--inline" data-screen="who-stats">Итоги</button><button type="button" class="ghost" data-act="who-new">Новая игра</button></div></div>`;
    }
    return `${head}<div class="who-empty"><p class="who-q">Кто из нас?</p>
      <p class="muted">Вам выпадает вопрос — каждый тайно выбирает: ${NAME.pupu} или ${NAME.denko}. Ответ второго откроется, когда ответите оба. Темы чередуются, вопросы в игре не повторяются.</p>
      <button type="button" class="cta" data-act="who-next" ${busy ? 'disabled' : ''}>Начать</button></div>`;
  }

  function whoAskHtml(me: Player, w: WhoView): string {
    const cur = w.cur!;
    const rival = other(me);
    const q = WBY.get(cur.id)!;
    const status = cur.mine
      ? `<span class="who-wait">Ждём ${named(rival, 'acc')}<i></i><i></i><i></i></span><br><span class="muted small">Пока ${rival === 'pupu' ? 'она' : 'он'} не ответит, можно передумать.</span>`
      : cur.theirs
        ? `${NAME[rival]} уже ${fem('выбрал', rival)} — твоя очередь. Ответ откроется, когда выберешь ты.`
        : `${NAME[rival]} не увидит твой ответ, пока не выберет сам${rival === 'pupu' ? 'а' : ''}.`;
    const pickBtn = (p: Player) =>
      `<button type="button" class="who-pick ${cur.mine === p ? 'is-on' : ''}" data-pick="${p}" aria-pressed="${cur.mine === p}" style="--c:${colorOf(p)}" ${busy ? 'disabled' : ''}>
        <b>${NAME[p]}</b><small>${p === me ? 'это я' : ''}</small></button>`;
    return `${whoMeta(w, cur.id, w.asked)}
      <p class="who-q">${esc(q.text)}</p>
      <div class="who-picks">${pickBtn('pupu')}${pickBtn('denko')}</div>
      <p class="who-status small">${status}</p>
      <div class="row row--end"><button type="button" class="ghost ghost--sm" data-screen="who-stats">Завершить и посмотреть итоги</button></div>`;
  }

  function whoRevealHtml(me: Player, w: WhoView, r: WhoRecord): string {
    const rival = other(me);
    const q = WBY.get(r.id)!;
    const kind = outcome(r);
    const mine = r[me];
    const theirs = r[rival];
    const fresh = revealed !== r.n;
    if (fresh) {
      revealed = r.n;
      revealFx = { kind, a: colorOf(mine), b: colorOf(theirs) };
    }
    const who = (p: Player) => (p === me ? 'ты' : NAME[p]);
    const title = kind === 'same' ? 'Совпало! ✨' : kind === 'mutual' ? 'Показали друг на друга 🫶' : 'Каждый — на себя 🙋';
    const sub =
      kind === 'same'
        ? `Вы оба считаете, что это ${who(mine)}.`
        : kind === 'mutual'
          ? 'Каждый думает, что это про второго. Интересно, кто из вас прав?'
          : 'Каждый уверен, что это про себя. Спорный вопрос — обсудите!';
    // результат мог остаться из прошлой игры, если второй уже начал новую
    const game = w.last?.n === r.n ? w.last.game : w.game;
    const n = w.log.findIndex((x) => x.n === r.n) + 1 || (game === w.game ? w.asked : 0);
    const card = (side: 'l' | 'r', label: string, p: Player) =>
      `<div class="who-card who-card--${side}" style="--c:${colorOf(p)}"><span class="muted small">${label}</span><b>${NAME[p]}</b></div>`;
    return `${whoMeta(w, r.id, n, game)}
      <p class="who-q">${esc(q.text)}</p>
      <div class="who-reveal who-reveal--${kind} ${fresh ? 'is-fresh' : ''}">${card('l', 'Ты', mine)}${card('r', NAME[rival], theirs)}</div>
      <p class="who-verdict">${title}</p>
      <p class="muted small center">${esc(sub)}</p>
      <div class="row row--center"><button type="button" class="cta cta--inline" data-act="who-next" ${busy ? 'disabled' : ''}>Дальше →</button>
        <button type="button" class="ghost" data-screen="who-stats">Итоги</button></div>`;
  }

  function whoStatsHtml(me: Player, t: TestsView, scope: 'game' | 'all'): string {
    const w = t.who;
    const rival = other(me);
    const s = scope === 'all' ? w.all : stats(w.log);
    const seg = `<div class="seg seg--inline" role="tablist">
        <button type="button" role="tab" data-scope="game" aria-selected="${scope === 'game'}">Игра №${w.game}</button>
        <button type="button" role="tab" data-scope="all" aria-selected="${scope === 'all'}">За всё время</button></div>`;
    const actions = `<div class="row row--center"><button type="button" class="cta cta--inline" data-screen="who">${w.cur || w.asked < w.total ? 'Продолжить игру' : 'К игре'}</button>
      <button type="button" class="ghost" data-act="who-new">Новая игра</button></div>`;
    const head = `<button type="button" class="ghost back" data-screen="home">← Тесты</button><h3 class="panel__sub">Итоги «Кто из нас?»</h3>${seg}`;
    if (!s.answered) return `${head}<p class="muted">${scope === 'game' ? 'В этой игре пока нет вопросов, на которые ответили оба.' : 'Пока нет сыгранных вопросов.'}</p>${actions}`;
    const row = (x: WhoStatsRow) => {
      const q = WBY.get(x.id);
      if (!q || !x.last) return '';
      const times = scope === 'all' && x.n > 1 ? `<small class="muted">разошлись ${x.differ} из ${x.n} раз</small>` : '';
      return `<li><p class="small">${WHO_CATS[q.cat].emoji} ${esc(q.text)}</p>
        <div class="pair pair--sm"><div><span class="muted small">Ты</span><b>${NAME[x.last[me]]}</b></div>
        <div><span class="muted small">${NAME[rival]}</span><b>${NAME[x.last[rival]]}</b></div></div>${times}</li>`;
    };
    const total = s.answered * 2;
    const cats = Object.entries(s.cats).sort((a, b) => b[1].same / b[1].n - a[1].same / a[1].n);
    return `${head}
      <div class="result-hero"><b>${pct(s.rate)}</b><span>совпадений</span></div>
      <div class="who-nums">
        <div><b>${s.answered}</b><span>отвечено</span></div>
        <div><b>${s.same}</b><span>совпало</span></div>
        <div><b>${s.differ}</b><span>разошлись</span></div>
        <div><b>${s.mutual}</b><span>друг на друга</span></div></div>
      <h3 class="panel__sub">Кого называли чаще</h3>
      <div class="bars">${(['pupu', 'denko'] as Player[]).map((p) => bar(NAME[p], s.named[p] / total, `${s.named[p]} из ${total}`, colorOf(p))).join('')}</div>
      <h3 class="panel__sub">По темам</h3>
      <div class="bars">${cats.map(([c, v]) => bar(`${WHO_CATS[c as keyof typeof WHO_CATS].emoji} ${WHO_CATS[c as keyof typeof WHO_CATS].label}`, v.same / v.n, `${v.same} из ${v.n}`)).join('')}</div>
      ${s.disputed.length ? `<h3 class="panel__sub">Самые спорные</h3><ul class="qa-list">${s.disputed.map(row).join('')}</ul>` : `<p class="muted small">Ни одного спорного вопроса — вы думаете одинаково!</p>`}
      ${s.mutualIds.length ? `<h3 class="panel__sub">Показали друг на друга 🫶</h3><ul class="qa-list">${s.mutualIds.map(row).join('')}</ul>` : ''}
      ${actions}`;
  }

  async function whoAct(a: string, pickFor?: Player): Promise<void> {
    const v = view();
    if (!v) return;
    if (pickFor) {
      const cur = v.t.who.cur;
      if (!cur || cur.mine === pickFor) return;
      if (await run('who', { id: cur.id, pick: pickFor })) host.haptic('light');
      return render();
    }
    if (a === 'who-next') {
      await run('who-next', {});
      return go({ kind: 'who' });
    }
    if (a === 'who-new') {
      const w = v.t.who;
      if ((w.log.length || w.cur) && !(await confirmAsk('Начать новую игру? Вопросы пойдут заново, а итоги этой игры останутся в статистике «За всё время».'))) return;
      if (await run('who-new', {})) host.toast('Новая игра! Первый вопрос уже ждёт вас обоих.');
      return go({ kind: 'who' });
    }
  }

  /** После отрисовки результата — хлопок, «чмок» или «бац» над карточками (один раз на результат). */
  function playReveal(): void {
    const f = revealFx;
    revealFx = null;
    const el = body.querySelector<HTMLElement>('.who-reveal.is-fresh');
    if (!f || !el) return;
    if (f.kind === 'same') host.haptic('success');
    setTimeout(() => {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      whoReveal(r.left + r.width / 2, r.top + r.height / 2, f.kind, f.a, f.b);
    }, f.kind === 'same' ? 380 : 260);
  }

  // ───────── отрисовка и события ─────────
  let shownKey = '';
  /** Чем кнопка отличается от соседних — чтобы найти её же после перерисовки. */
  const focusKey = (el: Element | null): string =>
    el instanceof HTMLElement && body.contains(el) && /^(BUTTON|SUMMARY)$/.test(el.tagName) ? `${el.tagName}${JSON.stringify(el.dataset)}` : '';

  let shownHtml = '';
  function render(quiet = false): void {
    if (panel.hidden) return;
    const v = view();
    if (!v) {
      body.innerHTML = `<p class="muted">Тесты — только для Ани и Денко.</p>`;
      return;
    }
    const { me, t } = v;
    let html = '';
    if (screen.kind === 'home') html = homeHtml(me, t);
    else if (screen.kind === 'q') html = questionHtml(me, t, screen.id);
    else if (screen.kind === 'results') html = resultsHtml(me, t);
    else if (screen.kind === 'dilemmas') html = dilemmasHtml(me, t);
    else if (screen.kind === 'iq') html = iq.listHtml(me, t);
    else if (screen.kind === 'iqr') html = iq.roundHtml(me, t, screen.id);
    else if (screen.kind === 'who') html = whoHtml(me, t);
    else if (screen.kind === 'who-stats') html = whoStatsHtml(me, t, screen.scope);
    else html = dilemmaHtml(me, t, screen.id);
    // Тот же экран с новыми данными: прокрутка, раскрытые списки и фокус остаются на месте.
    const key = JSON.stringify(screen);
    // Опрос ничего не поменял на этом экране — не трогаем DOM: нажатие не должно пропасть из-за перерисовки.
    if (quiet && key === shownKey && html === shownHtml) return;
    shownHtml = html;
    const keep = key === shownKey
      ? { top: panel.scrollTop, open: [...body.querySelectorAll('details')].map((d) => d.open), focus: focusKey(document.activeElement) }
      : null;
    shownKey = key;
    body.innerHTML = html;
    body.querySelectorAll<HTMLElement>('button').forEach(pressable);
    if (keep) {
      body.querySelectorAll('details').forEach((d, i) => (d.open = keep.open[i] ?? false));
      panel.scrollTop = keep.top;
      if (keep.focus) [...body.querySelectorAll<HTMLElement>('button, summary')].find((b) => focusKey(b) === keep.focus)?.focus({ preventScroll: true });
    }
    host.rendered();
    stale = false;
    playReveal();
  }

  /** Новый вид мира: не трогаем экран, пока человек печатает, — дорисуем, когда уйдёт из поля. */
  function refresh(): void {
    const a = document.activeElement;
    if (a && body.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName)) {
      stale = true;
      return;
    }
    render(true);
  }

  function go(s: Screen): void {
    screen = s;
    render();
    panel.scrollTop = 0;
    host.changed();
  }

  async function run(action: Action, payload: object): Promise<boolean> {
    if (busy) return false;
    busy = true;
    body.querySelectorAll<HTMLButtonElement>('[data-act],[data-save],[data-pick],[data-iq-pick],[data-iq-start]').forEach((b) => (b.disabled = true));
    try {
      return await host.act(action, payload);
    } finally {
      busy = false;
    }
  }

  async function save(): Promise<void> {
    const v = view();
    if (!v || screen.kind !== 'q' || !draft) return;
    const q = QBY.get(draft.id)!;
    if (!complete(q, draft.value) || (q.guess && !complete(q, draft.guess))) return;
    const id = draft.id;
    const ok = await run('compat', { id, value: draft.value, guess: q.guess ? draft.guess : undefined });
    if (!ok) return render();
    host.haptic('success');
    const after = view();
    // ответ второго уже есть — сразу показываем, совпало ли; иначе — к следующему вопросу без ответа
    if (after && id in after.t.compat.theirs) return go({ kind: 'q', id });
    const next = after ? nextOpen(after.t, QS.indexOf(q)) : undefined;
    if (next) return go({ kind: 'q', id: next.id });
    host.toast('Готово! Все вопросы отвечены.');
    go({ kind: 'home' });
  }

  async function dilemmaAct(a: string): Promise<void> {
    const v = view();
    if (!v || screen.kind !== 'd') return;
    const id = screen.id;
    const rival = other(v.me);
    if (a === 'pick') {
      const pick = picks.get(id);
      if (!pick || pick.option === null) return;
      if (pick.option === -1 && !pick.own.trim()) return host.toast('Напиши свой вариант');
      const ok = await run('dilemma', { id, option: pick.option, own: pick.option === -1 ? pick.own : undefined, why: pick.why });
      if (ok) {
        picks.delete(id);
        host.haptic('success');
        const st = view()?.t.dilemmas[id];
        if (st?.status === 'done') host.toast('Вы выбрали одно и то же — договорились!');
        else if (st?.status === 'talk') host.toast('Вы выбрали по-разному. Ищите компромисс!');
        else host.toast(`Выбор спрятан. Ждём ${named(rival, 'acc')}.`);
      }
      return render();
    }
    if (a === 'pick-edit') {
      const st = v.t.dilemmas[id];
      picks.set(id, { id, option: st?.mine?.option ?? null, own: st?.mine?.own ?? '', why: st?.mine?.why ?? '' });
      return render();
    }
    if (a === 'pick-cancel') {
      picks.delete(id); // черновик сброшен, сохранённый выбор остаётся
      return render();
    }
    if (a === 'propose') {
      const text = (texts[`prop:${id}`] ?? '').trim();
      if (!text) return host.toast('Напиши предложение или возьми подсказку 💡');
      if (await run('propose', { id, text, at: shownAt })) {
        delete texts[`prop:${id}`];
        host.haptic('success');
        host.toast(`Предложение у ${named(rival, 'gen')}`);
      }
      return render();
    }
    if (a === 'accept' || a === 'decline') {
      const ok = await run('respond', { id, ok: a === 'accept', note: a === 'decline' ? texts[`note:${id}`] ?? '' : '', at: shownAt });
      if (ok) {
        delete texts[`note:${id}`];
        host.haptic(a === 'accept' ? 'success' : 'light');
        host.toast(a === 'accept' ? 'Договорились! 🤝' : 'Ищите дальше — предложи свой вариант.');
      }
      return render();
    }
    if (a === 'yield') {
      if (!(await confirmAsk(`Согласиться с выбором ${named(rival, 'gen')}? Дилемма будет решена.`))) return;
      if (await run('yield', { id })) host.haptic('success');
      return render();
    }
    if (a === 'redo') {
      if (!(await confirmAsk('Обсудить заново? Нынешний итог уйдёт в историю, и вы выберете тайно ещё раз.'))) return;
      if (await run('redo', { id })) picks.delete(id);
      return render();
    }
  }

  function confirmAsk(text: string): Promise<boolean> {
    const tg = window.Telegram?.WebApp;
    return new Promise((resolve) => {
      if (tg?.initData && tg.isVersionAtLeast('6.2')) tg.showConfirm(text, (ok) => resolve(ok));
      else resolve(window.confirm(text));
    });
  }

  body.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!el || busy) return;
    const d = el.dataset;
    if (d.screen) return go(d.screen === 'who-stats' ? { kind: 'who-stats', scope: 'game' } : { kind: d.screen as 'home' | 'results' | 'dilemmas' | 'iq' | 'who' });
    if (d.iq) return go({ kind: 'iqr', id: d.iq });
    if (screen.kind === 'iqr' && iq.click(screen.id, d)) return;
    if (d.scope && screen.kind === 'who-stats') return go({ kind: 'who-stats', scope: d.scope as 'game' | 'all' });
    if (d.pick) return void whoAct('pick', d.pick as Player);
    if (d.act === 'who-next' || d.act === 'who-new') return void whoAct(d.act);
    if (d.go) return go({ kind: 'q', id: d.go });
    if (d.d) return go({ kind: 'd', id: d.d });
    if (screen.kind === 'q' && draft && (d.v !== undefined || d.g !== undefined)) {
      const q = QBY.get(draft.id)!;
      if (d.v !== undefined) draft.value = tap(q, draft.value, d.v);
      else draft.guess = tap(q, draft.guess, d.g!);
      host.haptic('light');
      return render();
    }
    if (d.save !== undefined) return void save();
    if (screen.kind === 'd') {
      const pick = picks.get(screen.id);
      if (d.opt !== undefined && pick) {
        pick.option = Number(d.opt);
        render();
        if (pick.option === -1) (document.getElementById('t-own') as HTMLInputElement | null)?.focus();
        return;
      }
      if (d.idea !== undefined) {
        const dl = DBY.get(screen.id)!;
        const me = view()?.me ?? 'pupu';
        texts[`prop:${screen.id}`] = personal(dl.ideas[Number(d.idea)], me);
        const ta = document.getElementById('t-prop') as HTMLTextAreaElement | null;
        if (ta) ta.value = texts[`prop:${screen.id}`];
        return;
      }
      if (d.act) return void dilemmaAct(d.act);
    }
  });

  // Набранное живёт в черновиках: перерисовка экрана его не сотрёт.
  body.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (screen.kind !== 'd') return;
    const id = screen.id;
    const pick = picks.get(id);
    if (t.id === 't-own' && pick) pick.own = t.value;
    if (t.id === 't-why' && pick) pick.why = t.value;
    if (t.id === 't-prop') texts[`prop:${id}`] = t.value;
    if (t.id === 't-note') texts[`note:${id}`] = t.value;
  });
  body.addEventListener('focusout', () => {
    setTimeout(() => {
      const a = document.activeElement;
      if (stale && !(a && body.contains(a) && /^(INPUT|TEXTAREA)$/.test(a.tagName))) render();
    }, 150);
  });

  setInterval(() => {
    if (!panel.hidden && screen.kind === 'iqr' && !busy) iq.tick(screen.id);
  }, 100);

  return {
    open(): void {
      panel.hidden = false;
      render();
      host.changed();
    },
    /** Снова на главный экран тестов (повторное нажатие «Тесты»). */
    home(): void {
      go({ kind: 'home' });
    },
    close(): void {
      panel.hidden = true;
      host.changed();
    },
    refresh,
    /** Сколько дилемм и раундов ждут моего хода (и ждёт ли «Кто из нас?») — число на кнопке «Тесты». */
    badge(): number {
      const v = view();
      if (!v) return 0;
      // игра «Кто из нас?» не ждёт, если человек прямо сейчас на её экране
      const watching = !panel.hidden && screen.kind === 'who';
      return DS.filter((d) => dilemmaState(v.me, v.t.dilemmas[d.id]).attention).length + iq.waiting(v.t) + Number(whoAttention(v.t.who) && !watching);
    },
  };
}

export type TestsScreen = ReturnType<typeof setupTests>;
