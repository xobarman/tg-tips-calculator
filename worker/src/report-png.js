import { Resvg } from '@cf-wasm/resvg';
import { renderCardSvg } from './report-card.js';
export async function renderPng(card, fonts) {
  const resvg = await Resvg.async(renderCardSvg(card), {font:{fontBuffers:fonts,loadSystemFonts:false,defaultFontFamily:'Noto Sans'}});
  const image = resvg.render();
  try { return image.asPng(); } finally { image.free?.(); resvg.free?.(); }
}
