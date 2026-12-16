// Запасная «планета» для устройств без WebGL: интерфейс тот же, но сцены нет. Игра от этого не останавливается —
// сектора открываются по номеру и стрелками, тесты, альбом и сердечки работают как обычно.
import { SECTOR_COUNT } from '../../shared/planet.mjs';
import type { PlanetView } from './planet';

export type PlanetApi = Pick<
  PlanetView,
  | 'setSky' | 'setMode' | 'setAutoRotate' | 'autoRotate' | 'paintCells' | 'select' | 'setMemories' | 'screenOf' | 'flyTo' | 'flying'
  | 'focused' | 'posterFrame' | 'zoomBy' | 'pause' | 'onPickCell' | 'onPickMemory' | 'onRestored'
> & { readonly cells: { readonly length: number }; readonly quality: { readonly name: PlanetView['quality']['name'] } };

export function flatPlanet(host: HTMLElement): PlanetApi {
  host.insertAdjacentHTML(
    'beforeend',
    `<div class="no-webgl"><p>На этом устройстве не получается нарисовать 3D-планету, но играть можно.</p>
      <button type="button" class="cta cta--inline">Открыть сектора</button></div>`,
  );
  host.classList.add('is-ready');
  const api: PlanetApi = {
    cells: { length: SECTOR_COUNT },
    quality: { name: 'low' },
    autoRotate: false,
    flying: false,
    focused: -1,
    onPickCell: () => {},
    onPickMemory: () => {},
    onRestored: () => {},
    setSky: () => {},
    setMode: () => {},
    setAutoRotate: () => {},
    paintCells: () => {},
    select: () => {},
    setMemories: () => {},
    screenOf: () => null,
    flyTo: () => {},
    posterFrame: () => {},
    zoomBy: () => {},
    pause: () => {},
  };
  host.querySelector('button')!.addEventListener('click', () => api.onPickCell(0));
  return api;
}
