// «Битва умов» — экраны раундов внутри «Тестов» (см. tests.ts). Вопрос приходит с сервера только после «Готов», время
// считает сервер; верных ответов в браузере нет, пока раунд не закончат оба (тогда их отдаёт iqreview).
import { IQ_ROUNDS, IQ_ROUND_BY_ID, IQ_PER_ROUND, IQ_RIGHT, IQ_BONUS, IQ_WRONG, IQ_READ_MS, iqBonus } from '../shared/iq.mjs';
import { NAMES, named } from '../shared/names.mjs';
import { act, ApiError, type IqReviewItem, type IqRoundView, type Player, type TestsView, type WorldView } from './api';

interface Round { id: string; emoji: string; title: string; about: string; limit: number }
const ROUNDS = IQ_ROUNDS as Round[];
const BY_ID = IQ_ROUND_BY_ID as Map<string, Round>;
const HALF = IQ_PER_ROUND / 2;
const EMPTY: IqRoundView = { n: 0, half: null, total: null, theirN: 0, theirTotal: null, winner: null, cur: null };
// Палец после «Готов» ещё над экраном: первые мгновения нажатия на варианты не считаем.
const TAP_GUARD_MS = 350;

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const other = (p: Player): Player => (p === 'pupu' ? 'denko' : 'pupu');
const fem = (stem: string, p: Player) => (p === 'pupu' ? `${stem}а` : stem);
const signed = (x: number) => (x > 0 ? `+${x}` : x < 0 ? `−${-x}` : '0');
const score = (x: number) => (x < 0 ? `−${-x}` : String(x));
const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10, dd = n % 100;
  return d === 1 && dd !== 11 ? one : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
};
/** Картинки приходят готовым SVG из нашего банка, остальное — текст. */
const optionHtml = (o: string) => (o.startsWith('<svg') ? o : esc(o));

export interface IqHost {
  world(): WorldView | null;
  run(action: 'iqstart' | 'iqanswer', body: object): Promise<boolean>;
  render(): void;
  toast(text: string): void;
  haptic(k: 'success' | 'error' | 'light'): void;
}

export function setupIq(host: IqHost, body: HTMLElement) {
  let shown: { key: string; startedAt: number; sentTimeout: boolean } | null = null;
  const reviews = new Map<string, IqReviewItem[]>();
  const loading = new Set<string>();

  const roundOf = (t: TestsView, id: string): IqRoundView => t.iq[id] ?? EMPTY;

  /** Общий счёт — по раундам, которые закончили оба. */
  function standings(me: Player, t: TestsView) {
    const s = { played: 0, myWins: 0, theirWins: 0, mine: 0, theirs: 0 };
    for (const { id } of ROUNDS) {
      const r = roundOf(t, id);
      if (!r.winner) continue;
      s.played += 1;
      if (r.winner === me) s.myWins += 1;
      else if (r.winner !== 'draw') s.theirWins += 1;
      s.mine += r.total?.points ?? 0;
      s.theirs += r.theirTotal?.points ?? 0;
    }
    return s;
  }

  function scoreHtml(me: Player, t: TestsView): string {
    const s = standings(me, t);
    if (!s.played) return '';
    return `<div class="duel"><div><span class="muted small">Ты</span><b>${s.myWins}</b><small>${score(s.mine)}</small></div>
      <span class="duel__mid">победы в раундах<br>и очки</span>
      <div><span class="muted small">${NAMES[other(me)]}</span><b>${s.theirWins}</b><small>${score(s.theirs)}</small></div></div>`;
  }

  /** Карточка на главном экране тестов. */
  function cardHtml(me: Player, t: TestsView): string {
    const done = ROUNDS.filter((r) => roundOf(t, r.id).total).length;
    const wait = waiting(t);
    return `<div class="test-card">
        <div class="test-card__head"><span class="test-card__icon" aria-hidden="true">🧠</span>
          <div><h3>Битва умов</h3><p class="muted small">${ROUNDS.length} раундов по ${IQ_PER_ROUND} вопросов: логика, узоры, слова, космос, история и не только. Вопросы у вас одинаковые, за скорость — бонус.</p></div></div>
        ${scoreHtml(me, t)}
        <div class="row"><button type="button" class="cta cta--inline" data-screen="iq">${done ? 'К раундам' : 'Начать'}${wait ? ` · твоя очередь: ${wait}` : ''}</button></div>
      </div>`;
  }

  function stateOf(me: Player, r: IqRoundView): { key: string; label: string } {
    const rival = other(me);
    if (r.winner) return r.winner === 'draw' ? { key: 'done', label: 'ничья' } : r.winner === me ? { key: 'done', label: 'победа за тобой 🏆' } : { key: 'talk', label: `победа за ${named(rival, 'ins')}` };
    if (r.total) return { key: 'wait', label: r.theirN ? `ждём ${named(rival, 'acc')}: ${r.theirN} из ${IQ_PER_ROUND}` : `ждём ${named(rival, 'acc')}` };
    if (r.n || r.cur) return { key: 'pick', label: `пройдено ${r.n} из ${IQ_PER_ROUND}` };
    if (r.theirN === IQ_PER_ROUND) return { key: 'pick', label: `${NAMES[rival]} уже ${fem('закончил', rival)} — твоя очередь` };
    return { key: 'new', label: 'новый раунд' };
  }

  function listHtml(me: Player, t: TestsView): string {
    return `<button type="button" class="ghost back" data-screen="home">← Тесты</button>
      <h3 class="panel__sub">Битва умов</h3>
      ${scoreHtml(me, t)}
      <ul class="dlist">${ROUNDS.map((r) => {
        const s = stateOf(me, roundOf(t, r.id));
        return `<li><button type="button" class="dlist__item ${s.key === 'pick' ? 'is-hot' : ''}" data-iq="${r.id}">
          <span class="dlist__icon" aria-hidden="true">${r.emoji}</span>
          <span><b>${esc(r.title)}</b><small class="muted">${esc(r.about)}</small><small class="state state--${s.key}">${esc(s.label)}</small></span></button></li>`;
      }).join('')}</ul>
      <p class="muted small">Это игра, а не измерение IQ: она показывает, кто сегодня догадливее, а не кто умнее.</p>`;
  }

  const head = (r: Round, n: number) => `<button type="button" class="ghost back" data-screen="iq">← Раунды</button>
    <div class="dilemma-head"><span aria-hidden="true">${r.emoji}</span><h3>${esc(r.title)}</h3></div>
    <div class="progress"><i style="--x:${(n / IQ_PER_ROUND).toFixed(3)}"></i></div>`;

  function readyHtml(me: Player, t: TestsView, r: Round, v: IqRoundView): string {
    const half = v.n === HALF && v.half
      ? `<div class="agreed"><span class="muted small">Середина раунда</span><b>${v.half.right} из ${HALF} верно · ${score(v.half.points)} ${plural(Math.abs(v.half.points), 'очко', 'очка', 'очков')}</b><small class="muted">Хорошее место, чтобы передохнуть. Какие именно ответы верны, узнаете после раунда.</small></div>`
      : '';
    return `${head(r, v.n)}${half}
      <div class="iq-ready"><span class="muted small">Вопрос ${v.n + 1} из ${IQ_PER_ROUND}. Тема</span><b>${esc(t.iqHints[r.id])}</b></div>
      <ul class="iq-rules">
        <li><b>+${IQ_RIGHT}</b> за верный ответ и ещё <b>до ${IQ_BONUS}</b> за скорость</li>
        <li>Первые ${IQ_READ_MS / 1000} секунд бонус полный — успеешь прочитать. Дальше он тает и к ${r.limit}-й секунде исчезает</li>
        <li>Ошибка — <b>${signed(IQ_WRONG)}</b>, «не знаю» и вышедшее время — <b>0</b>. Угадывать наугад невыгодно</li>
      </ul>
      <button type="button" class="cta" data-iq-start>${me === 'pupu' ? 'Готова' : 'Готов'}</button>
      <p class="muted small center">Пауза — между вопросами: выходи когда угодно, раунд подождёт. Начатый вопрос время не останавливает.</p>`;
  }

  function questionHtml(r: Round, v: IqRoundView): string {
    const q = v.cur!;
    const pics = q.options[0].startsWith('<svg');
    return `<div class="iq-top"><span class="muted small">${r.emoji} ${v.n + 1} из ${IQ_PER_ROUND}</span><span class="iq-clock" id="iq-clock" role="timer"></span><span class="iq-bonus" id="iq-bonus"></span></div>
      <div class="progress progress--time"><i id="iq-time"></i></div>
      <p class="tq">${esc(q.text)}</p>
      ${q.art ? `<div class="iq-art">${q.art}</div>` : ''}
      <div class="options ${pics ? 'options--pics' : ''}">${q.options.map((o, i) => `<button type="button" class="option" data-iq-pick="${i}" ${pics ? `aria-label="Вариант ${i + 1}"` : ''}>${optionHtml(o)}</button>`).join('')}</div>
      <button type="button" class="ghost iq-skip" data-iq-pick="-1">Не знаю · 0 очков</button>`;
  }

  function doneHtml(me: Player, r: Round, v: IqRoundView): string {
    const rival = other(me);
    const mine = v.total!;
    if (!v.winner) {
      return `${head(r, v.n)}<div class="result-hero"><b>${score(mine.points)}</b><span>${plural(Math.abs(mine.points), 'очко', 'очка', 'очков')} · ${mine.right} из ${IQ_PER_ROUND} верно</span></div>
        <p class="center">Раунд пройден! Теперь очередь ${named(rival, 'gen')}${v.theirN ? ` — пройдено ${v.theirN} из ${IQ_PER_ROUND}` : ''}.</p>
        <p class="muted small center">Победитель и разбор с верными ответами откроются, когда закончите оба.</p>
        <button type="button" class="cta" data-screen="iq">К раундам</button>`;
    }
    const th = v.theirTotal!;
    const title = v.winner === 'draw' ? 'Ничья!' : v.winner === me ? 'Раунд за тобой! 🏆' : `Раунд за ${named(rival, 'ins')}`;
    const items = reviews.get(r.id);
    if (!items) void load(r.id);
    return `${head(r, v.n)}<h3 class="center">${title}</h3>
      <div class="duel"><div><span class="muted small">Ты</span><b>${score(mine.points)}</b><small>${mine.right} верно</small></div><span class="duel__mid">очки</span>
        <div><span class="muted small">${NAMES[rival]}</span><b>${score(th.points)}</b><small>${th.right} верно</small></div></div>
      <h3 class="panel__sub">Разбор</h3>
      ${items ? `<ol class="iq-review">${items.map((q) => reviewItem(q, rival)).join('')}</ol>` : `<p class="muted">Загружаю ответы…</p><button type="button" class="ghost" data-iq-reload>Загрузить ещё раз</button>`}`;
  }

  function reviewItem(q: IqReviewItem, rival: Player): string {
    const who = (label: string, a: { pick: number | null; points: number }) =>
      `<span class="iq-who ${a.points > 0 ? 'is-ok' : ''}">${label}: ${a.pick === null ? 'без ответа' : a.points > 0 ? 'верно' : 'мимо'} (${signed(a.points)})</span>`;
    const tag = (i: number) => [q.mine.pick === i ? 'ты' : '', q.theirs.pick === i ? NAMES[rival] : ''].filter(Boolean).join(', ');
    return `<li><p>${esc(q.text)}</p>${q.art ? `<div class="iq-art iq-art--sm">${q.art}</div>` : ''}
      <ul class="iq-answers ${q.options[0].startsWith('<svg') ? 'iq-answers--pics' : ''}">${q.options.map((o, i) => `<li class="${i === q.right ? 'is-right' : ''}">${i === q.right ? '<span class="iq-tick" aria-label="верно">✓</span>' : ''}${optionHtml(o)}${tag(i) ? ` <small>${tag(i)}</small>` : ''}</li>`).join('')}</ul>
      <p class="small">${esc(q.why)}</p><p class="small">${who('Ты', q.mine)} ${who(NAMES[rival], q.theirs)}</p></li>`;
  }

  async function load(round: string): Promise<void> {
    if (loading.has(round)) return;
    loading.add(round);
    try {
      const res = await act('iqreview', { round });
      if (res.review) reviews.set(round, res.review);
      host.render();
    } catch (e) {
      host.toast(e instanceof ApiError ? e.message : 'Не получилось загрузить разбор');
    } finally {
      loading.delete(round);
    }
  }

  function roundHtml(me: Player, t: TestsView, id: string): string {
    const r = BY_ID.get(id)!;
    const v = roundOf(t, id);
    if (v.cur) {
      const key = `${me}:${id}:${v.cur.at}`;
      // Сколько времени уже прошло, говорит сервер: часы телефона могут врать.
      if (shown?.key !== key) shown = { key, startedAt: Date.now() - Math.max(0, host.world()!.now - v.cur.at), sentTimeout: false };
      return questionHtml(r, v);
    }
    return v.total ? doneHtml(me, r, v) : readyHtml(me, t, r, v);
  }

  /** Время и бонус на экране. Вышло — отправляем пропуск, сервер и сам закрыл бы вопрос. */
  function tick(id: string | null): void {
    const w = host.world();
    const v = id && w?.tests?.iq[id];
    const bar = document.getElementById('iq-time');
    if (!v || !v.cur || !shown || !bar) return;
    const { limit } = BY_ID.get(id)!;
    const ms = Date.now() - shown.startedAt;
    const left = Math.max(0, limit * 1000 - ms);
    bar.style.setProperty('--x', (left / (limit * 1000)).toFixed(4));
    const clock = `${Math.ceil(left / 1000)} с`;
    const bonus = `бонус +${iqBonus(ms, limit)}`;
    const c = document.getElementById('iq-clock')!, b = document.getElementById('iq-bonus')!;
    if (c.textContent !== clock) c.textContent = clock;
    if (b.textContent !== bonus) b.textContent = bonus;
    c.classList.toggle('is-low', left < 8000);
    if (left > 0 || shown.sentTimeout) return;
    shown.sentTimeout = true;
    void answer(id, null, true);
  }

  async function answer(id: string, pick: number | null, late = false): Promise<void> {
    const v = host.world()?.tests?.iq[id];
    if (!v?.cur) return;
    const ok = await host.run('iqanswer', { round: id, n: v.n, pick });
    if (ok && late) host.toast('Время вышло');
    if (ok) host.haptic(host.world()?.tests?.iq[id]?.total ? 'success' : 'light');
    host.render();
  }

  /** Нажатие на кнопку экрана раунда; true — обработано. */
  function click(id: string, d: DOMStringMap): boolean {
    if (d.iqStart !== undefined) {
      void host.run('iqstart', { round: id }).then(() => {
        host.render();
        body.parentElement!.scrollTop = 0;
      });
      return true;
    }
    if (d.iqPick !== undefined) {
      if (shown && Date.now() - shown.startedAt < TAP_GUARD_MS) return true;
      const i = Number(d.iqPick);
      void answer(id, i < 0 ? null : i);
      return true;
    }
    if (d.iqReload !== undefined) {
      void load(id);
      return true;
    }
    return false;
  }

  /** Раунды, которые второй уже закончил, а я — нет. */
  const waiting = (t: TestsView) => ROUNDS.filter((r) => roundOf(t, r.id).theirN === IQ_PER_ROUND && !roundOf(t, r.id).total).length;

  return { cardHtml, listHtml, roundHtml, tick, click, waiting, has: (id: string) => BY_ID.has(id) };
}
