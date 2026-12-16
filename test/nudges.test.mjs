// Сообщения бота «Аня скучает по тебе»: имя того, кто держит, его род, без повторов подряд.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NUDGE_COUNT, nudgeText, makeNudger } from '../shared/nudges.mjs';

const ANYA = /Аня|Ани|Ане|Аню|Аней/;

test('фразы: имя того, кто держит, в его роде; имени второго нет; все разные', () => {
  assert.ok(NUDGE_COUNT >= 20, 'фраз хватает на разнообразие');
  for (const from of ['pupu', 'denko']) {
    const texts = Array.from({ length: NUDGE_COUNT }, (_, i) => nudgeText(from, i));
    assert.equal(new Set(texts).size, NUDGE_COUNT, 'без одинаковых');
    for (const t of texts) {
      assert.ok(t.length > 10 && t.length < 120, t);
      if (from === 'pupu') {
        assert.match(t, ANYA, t);
        assert.doesNotMatch(t, /Денко/, t);
        assert.doesNotMatch(t, /соскучился|зажал |решил,|\sон\s/, `женский род: ${t}`); // \b с кириллицей не работает
      } else {
        assert.match(t, /Денко/, t);
        assert.doesNotMatch(t, ANYA, t);
        assert.doesNotMatch(t, /соскучилась|зажала|решила|\sона\s/, `мужской род: ${t}`);
      }
      assert.doesNotMatch(t, /undefined|\{|\}/, t);
    }
  }
  assert.equal(nudgeText('pupu', 0), 'Аня скучает по тебе 💜');
  assert.equal(nudgeText('denko', 0), 'Денко скучает по тебе 💚');
  assert.match(nudgeText('pupu', 3), /^Ане очень не хватает тебя/);
});

test('колода: пока не прозвучали все, без повторов; на стыке колод та же фраза не идёт подряд', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let x = seed;
    const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
    const next = makeNudger(rnd);
    const seen = [];
    for (let i = 0; i < NUDGE_COUNT * 3; i++) seen.push(next('pupu'));
    for (let k = 0; k < 3; k++) assert.equal(new Set(seen.slice(k * NUDGE_COUNT, (k + 1) * NUDGE_COUNT)).size, NUDGE_COUNT);
    for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i], seen[i - 1], `подряд: ${seen[i]}`);
    assert.match(next('denko'), /Денко/, 'у второго своя колода');
  }
});
