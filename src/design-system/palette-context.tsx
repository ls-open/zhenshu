import React, {createContext, useContext} from 'react';
import {requirePalette, type Palette} from './palette';

const PaletteContext = createContext<Palette | null>(null);

export const PaletteProvider = <T extends Palette>({palette, children}: {palette: T; children: React.ReactNode}) => (
  <PaletteContext.Provider value={palette}>{children}</PaletteContext.Provider>
);

/** 作品可以声明自己的扩展令牌；底座只依赖 Palette 中的基础阅读角色。 */
export const usePalette = <T extends Palette = Palette>(): T =>
  requirePalette(useContext(PaletteContext) as T | null);
