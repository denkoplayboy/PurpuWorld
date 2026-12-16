// Имена игроков с падежами. Внутренние ключи ('pupu', 'denko') не менять: они лежат в world.json и в секретах
// fly.io (PUPU_ID), а на экран попадают только имена отсюда. «Денко» не склоняется.

/** @typedef {'pupu' | 'denko'} PlayerKey */
/** @typedef {'nom' | 'gen' | 'dat' | 'acc' | 'ins' | 'pre'} Case */

/** @type {Record<PlayerKey, Record<Case, string>>} */
const CASES = {
  //       кто?        у кого?     кому?       кого?       с кем?       о ком?
  pupu: { nom: 'Аня', gen: 'Ани', dat: 'Ане', acc: 'Аню', ins: 'Аней', pre: 'Ане' },
  denko: { nom: 'Денко', gen: 'Денко', dat: 'Денко', acc: 'Денко', ins: 'Денко', pre: 'Денко' },
};

/** @type {Record<PlayerKey, string>} */
export const NAMES = { pupu: CASES.pupu.nom, denko: CASES.denko.nom };

/** Имя в нужном падеже: named('pupu', 'gen') → «Ани». @param {PlayerKey} player @param {Case} [c] */
export const named = (player, c = 'nom') => CASES[player][c];

/** «об Ане», «о Денко». @param {PlayerKey} player */
export const about = (player) => `${/^[АОУЭИ]/.test(CASES[player].pre) ? 'об' : 'о'} ${CASES[player].pre}`;

/** Записи журнала, сделанные до переименования, хранятся готовым текстом — правим их при загрузке мира. */
export const renameOldNews = (/** @type {string} */ text) =>
  text
    .replace(/факт о Пупу/g, `факт ${about('pupu')}`)
    .replace(/(Очередь|выбором) Пупу/g, `$1 ${named('pupu', 'gen')}`)
    .replace(/Пупу/g, NAMES.pupu);
