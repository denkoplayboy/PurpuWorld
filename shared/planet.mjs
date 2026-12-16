// Отдельно от game.mjs: это число нужно и клиенту, а game.mjs тянет за собой ответы «Битвы умов» (iq-bank.mjs),
// которым в браузере не место. Из src/ импортировать game.mjs нельзя — за этим следит test/iq.test.mjs.
// Число секторов совпадает с сеткой на клиенте (src/planet/grid.ts).
export const SECTOR_COUNT = 122;
