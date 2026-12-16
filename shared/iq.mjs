// «Битва умов»: 10 раундов по 12 вопросов, один раунд — одна сфера. Здесь — то, что можно знать клиенту: названия
// раундов, время и подсчёт очков. Сами вопросы и ответы лежат в iq-bank.mjs, и клиент их НЕ импортирует: вопрос
// приходит с сервера только после кнопки «Готов», а верные ответы — когда раунд закончили оба.

export const IQ_PER_ROUND = 12;
/** limit — секунды на вопрос: головоломкам нужно больше времени, чем знаниям. id раундов не менять: они в world.json. */
export const IQ_ROUNDS = [
  { id: 'logic', emoji: '🧩', title: 'Логика', about: 'Выводы, хитрые условия и ловушки мышления', limit: 75 },
  { id: 'shapes', emoji: '🔷', title: 'Узоры и пространство', about: 'Закономерности, повороты, развёртки', limit: 60 },
  { id: 'words', emoji: '🔤', title: 'Слова', about: 'Смыслы, происхождение, аналогии', limit: 40 },
  { id: 'space', emoji: '🪐', title: 'Космос', about: 'Планеты, звёзды и жизнь без тяжести', limit: 35 },
  { id: 'nature', emoji: '🦑', title: 'Живая природа', about: 'Животные, растения и их странности', limit: 35 },
  { id: 'human', emoji: '🧠', title: 'Тело и мозг', about: 'Как мы устроены и как нас обманывает голова', limit: 35 },
  { id: 'earth', emoji: '🌍', title: 'География', about: 'Земля, какой её не видно на карте', limit: 35 },
  { id: 'past', emoji: '🏺', title: 'История и быт', about: 'Как жили люди и что откуда взялось', limit: 35 },
  { id: 'art', emoji: '🎭', title: 'Искусство', about: 'Картины, книги, музыка и кино', limit: 35 },
  { id: 'matter', emoji: '⚗️', title: 'Физика и химия вокруг', about: 'Почему всё ведёт себя именно так', limit: 40 },
];
export const IQ_ROUND_BY_ID = new Map(IQ_ROUNDS.map((r) => [r.id, r]));

// Очки. Верно — 100 и до 50 за скорость: первые 5 секунд бонус полный (время прочитать), дальше тает до нуля.
// Ошибка — минус 60, «не знаю» и вышедшее время — 0. Вариантов всегда 4, поэтому мгновенный ответ наугад в среднем
// даёт 150/4 − 60·3/4 = −7,5 очка: тыкать не глядя хуже, чем честно пропустить.
export const IQ_RIGHT = 100;
export const IQ_BONUS = 50;
export const IQ_WRONG = -60;
export const IQ_READ_MS = 5000;

/** Бонус за скорость через ms после показа вопроса. */
export function iqBonus(ms, limitSec) {
  const left = (limitSec * 1000 - ms) / (limitSec * 1000 - IQ_READ_MS);
  return Math.round(IQ_BONUS * Math.max(0, Math.min(1, left)));
}

/** Очки за ответ: ok — true (верно), false (ошибка) или null (пропуск, время вышло). */
export function iqPoints(ok, ms, limitSec) {
  if (ok === null) return 0;
  return ok ? IQ_RIGHT + iqBonus(ms, limitSec) : IQ_WRONG;
}
