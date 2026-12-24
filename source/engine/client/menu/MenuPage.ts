import { K } from '../../../shared/Keys.ts';
import type { MenuPic } from '../Menu.ts';
import { MenuItem } from './MenuItem.ts';
import { MenuViewport } from './MenuViewport.ts';
import M from '../Menu.ts';
import Host from '../../common/Host.ts';
import S from '../Sound.ts';

interface MenuPageConfig {
  readonly items?: MenuItem[];
  readonly layout?: MenuLayout | null;
  readonly title?: string | null;
  readonly titlePic?: MenuPic | null;
  readonly logoPic?: MenuPic | null;
  /**
   * The virtual drawing-space this page's coordinates are expressed in -- defaults to
   * `MenuViewport.classic` (320x200, pixel-doubled), matching every built-in page. A mod
   * replacing its own pages with a bespoke, wider layout sets this instead of hand-deriving a
   * resolution-aware transform per drawing call.
   */
  readonly viewport?: MenuViewport;
  readonly onEnter?: () => void;
  readonly onExit?: () => void;
  readonly onEscape?: (() => void) | null;
  readonly onConfirm?: (() => void) | null;
  readonly customDraw?: ((page: MenuPage) => void) | null;
  readonly customHandleInput?: ((key: K, page: MenuPage, defaultHandleInput: (key: K) => boolean) => boolean) | null;
  readonly customGetBackButtonAnchor?: (() => BackButtonAnchor | null) | null;
  /**
   * Whether showing this page should freeze single-player world simulation (monster think,
   * physics, round timers, ...) the way the classic Quake pause menu does -- `true` by default,
   * matching every existing page. Set `false` for pages meant to stay open over a live,
   * always-running world (e.g. an in-game buy menu in a coop mod), where freezing gameplay for
   * every other connected player just because one player opened a menu would be wrong. Has no
   * effect once `SV.svs.maxclients >= 2` -- multiplayer/coop servers never auto-pause on menu
   * open in the first place, regardless of this flag.
   */
  readonly pausesGame?: boolean;
}

interface VerticalLayoutConfig {
  readonly startY?: number;
  readonly spacing?: number;
  readonly labelX?: number;
  readonly valueX?: number | null;
  readonly showCursor?: boolean;
  readonly cursorX?: number;
}

interface ImageBasedLayoutConfig {
  readonly backgroundPic?: MenuPic | null;
  readonly backgroundX?: number;
  readonly backgroundY?: number;
  readonly cursorX?: number;
  readonly cursorYBase?: number;
  readonly cursorYSpacing?: number;
}

interface ListLayoutConfig {
  readonly startX?: number;
  readonly startY?: number;
  readonly spacing?: number;
  readonly cursorX?: number;
}

interface GridLayoutConfig {
  readonly columns?: number;
  readonly startX?: number;
  readonly startY?: number;
  readonly columnSpacing?: number;
  readonly rowSpacing?: number;
}

export interface MenuLayout {
  draw(items: MenuItem[], focusedIndex: number): void;

  /**
   * Resolve which item, if any, occupies the given point in virtual menu-space coordinates.
   * @returns The index of the focusable item under the point, or null if none.
   */
  hitTest(items: MenuItem[], px: number, py: number): number | null;

  /**
   * Resolve where an arrow key moves the cursor, for a layout whose items are not one below the other. `MenuPage` asks
   * it when the focused item did not use the key itself. A layout without this method gets the default: Up and Down
   * go through the items in order, Left and Right do nothing.
   * @param items The page's items.
   * @param focusedIndex Index of the item the cursor is on.
   * @param key One of the four arrow keys.
   * @returns The index to move to, `focusedIndex` when there is nowhere to go, or null to leave the key to the default.
   */
  navigate?(items: MenuItem[], focusedIndex: number, key: K): number | null;
}

/** Where M should draw/hit-test the page-agnostic Back/Close button, in virtual menu-space. */
export interface BackButtonAnchor {
  readonly centerX: number;
  readonly y: number;
}

/**
 * A menu page containing items with automatic navigation.
 */
export class MenuPage {
  items: MenuItem[];
  layout: MenuLayout | null;
  title: string | null;
  titlePic: MenuPic | null;
  logoPic: MenuPic | null;
  viewport: MenuViewport;
  cursor: number;
  onEnter: () => void;
  onExit: () => void;
  onEscape: (() => void) | null;
  onConfirm: (() => void) | null;
  customDraw: ((page: MenuPage) => void) | null;
  customHandleInput: ((key: K, page: MenuPage, defaultHandleInput: (key: K) => boolean) => boolean) | null;
  customGetBackButtonAnchor: (() => BackButtonAnchor | null) | null;
  pausesGame: boolean;

  constructor(config: MenuPageConfig = {}) {
    this.items = config.items || [];
    this.layout = config.layout || null;
    this.title = config.title || null;
    this.titlePic = config.titlePic || null;
    this.logoPic = config.logoPic || null;
    this.viewport = config.viewport ?? MenuViewport.classic;
    this.cursor = 0;
    this.onEnter = config.onEnter || (() => {});
    this.onExit = config.onExit || (() => {});
    this.onEscape = config.onEscape || null;
    this.onConfirm = config.onConfirm || null;
    this.customDraw = config.customDraw || null;
    this.customHandleInput = config.customHandleInput || null;
    this.customGetBackButtonAnchor = config.customGetBackButtonAnchor || null;
    this.pausesGame = config.pausesGame ?? true;

    // Find first focusable item
    this._moveCursorToFirstFocusable();
  }

  /**
   * Initialize the menu page (called once when menu system is set up).
   */
  async init(): Promise<void> {
  }

  /**
   * Draw the menu page.
   */
  draw(): void {
    M.withRenderingPage(this, () => {
      // Corner logo (e.g. the Quake plaque) shown alongside the title on several built-in screens.
      if (this.logoPic) {
        M.DrawPic(16, 4, this.logoPic);
      }

      // Draw title if provided
      const centerX = this.viewport.width / 2;
      if (this.titlePic) {
        const titleX = centerX - Math.floor((this.titlePic.width ?? 0) / 2);
        M.DrawPic(titleX, 4, this.titlePic);
      } else if (this.title) {
        const titleX = centerX - (this.title.length * 8) / 2;
        M.Print(titleX, 8, this.title);
      }

      // Custom drawing (for special menus)
      if (this.customDraw) {
        this.customDraw(this);
        return;
      }

      // Use layout system
      this.layout?.draw(this.items, this.cursor);
    });
  }

  /**
   * Handle keyboard input. Delegates to `customHandleInput` when configured (e.g. a page that
   * needs extra keys beyond the generic navigation below, like Left/Right page-turning or a
   * Yes/No dialog prompt) -- it decides whether to fall back to the default handling via the
   * `defaultHandleInput` callback it's passed.
   * @returns True if input was handled.
   */
  handleInput(key: K): boolean {
    if (this.customHandleInput) {
      return this.customHandleInput(key, this, (k) => this._defaultHandleInput(k));
    }

    return this._defaultHandleInput(key);
  }

  /**
   * The generic navigation/activation behavior every page gets unless overridden via
   * `customHandleInput`.
   * @returns True if input was handled.
   */
  protected _defaultHandleInput(key: K): boolean {
    // Let focused item handle input first
    const focused = this.items[this.cursor];
    if (focused && focused.handleInput(key)) {
      return true;
    }

    if (key === K.ESCAPE && this.onEscape) {
      this.onEscape();
      return true;
    }

    if (key === K.ENTER && this.onConfirm) {
      this.onConfirm();
      return true;
    }

    if (this._navigateLayout(key)) {
      return true;
    }

    // Generic navigation
    if (key === K.DOWNARROW) {
      this._moveCursor(1);
      return true;
    }

    if (key === K.UPARROW) {
      this._moveCursor(-1);
      return true;
    }

    // A click activates whatever item is under the cursor. Position-aware widgets (e.g. Slider)
    // get first refusal via handleClick(); everything else falls back to Enter's semantics,
    // the same way Enter activates the currently focused item.
    if (key === K.MOUSE1) {
      const index = this.layout?.hitTest(this.items, M.mouseX, M.mouseY) ?? null;
      if (index === null) {
        return false;
      }

      this.cursor = index;
      const item = this.items[index];
      if (item.handleClick(M.mouseX, M.mouseY)) {
        return true;
      }

      return item.handleInput(K.ENTER);
    }

    return false;
  }

  /**
   * Forward a text paste to the focused item, if it supports one.
   * @returns True if the focused item consumed the paste.
   */
  handlePaste(text: string): boolean {
    return this.items[this.cursor]?.handlePaste(text) ?? false;
  }

  /**
   * Move the cursor to whatever focusable item is under the given point, without playing the
   * keyboard-navigation sound. Called on every mouse move while this page is active.
   */
  updateHover(mx: number, my: number): void {
    const index = this.layout?.hitTest(this.items, mx, my) ?? null;
    if (index !== null && index !== this.cursor && this.items[index]?.focusable) {
      this.cursor = index;
    }
  }

  /**
   * Where M should draw/hit-test the page-agnostic Back/Close button for this page. Returns
   * null (the default) to use the standard bottom-left corner unless `customGetBackButtonAnchor`
   * is configured, e.g. a dialog centering it under its own message box.
   * @returns The button's anchor, or null to use the default corner.
   */
  getBackButtonAnchor(): BackButtonAnchor | null {
    return this.customGetBackButtonAnchor ? this.customGetBackButtonAnchor() : null;
  }

  /**
   * Called when menu becomes active.
   */
  activate(): void {
    this._moveCursorToFirstFocusable();

    for (const item of this.items) {
      item.activate();
    }

    this.onEnter();
  }

  /**
   * Called when menu becomes inactive.
   */
  deactivate(): void {
    for (const item of this.items) {
      item.deactivate();
    }

    this.onExit();
  }

  /**
   * Let the layout move the cursor with an arrow key, see {@link MenuLayout.navigate}.
   * @returns True if the layout knew what to do with the key.
   */
  protected _navigateLayout(key: K): boolean {
    if (key !== K.UPARROW && key !== K.DOWNARROW && key !== K.LEFTARROW && key !== K.RIGHTARROW) {
      return false;
    }

    const index = this.layout?.navigate?.(this.items, this.cursor, key) ?? null;

    if (index === null) {
      return false;
    }

    if (index !== this.cursor) {
      this.cursor = index;
      S.LocalSound(M.sfx_menu1);
    }

    return true;
  }

  /**
   * Move cursor by offset, skipping non-focusable items.
   */
  protected _moveCursor(offset: number): void {
    if (!this.items.length) {
      return;
    }

    const start = this.cursor;
    let attempts = 0;
    const maxAttempts = this.items.length;

    do {
      this.cursor += offset;

      // Wrap around
      if (this.cursor < 0) {
        this.cursor = this.items.length - 1;
      } else if (this.cursor >= this.items.length) {
        this.cursor = 0;
      }

      attempts++;

      // Check if current item is focusable
      if (this.items[this.cursor]?.focusable) {
        S.LocalSound(M.sfx_menu1);
        return;
      }
    } while (attempts < maxAttempts && this.cursor !== start);
  }

  /**
   * Move cursor to first focusable item.
   */
  protected _moveCursorToFirstFocusable(): void {
    this.cursor = 0;
    if (!this.items.length) {
      return;
    }

    // If current item is not focusable, find first focusable
    if (!this.items[this.cursor]?.focusable) {
      for (let index = 0; index < this.items.length; index++) {
        if (this.items[index]?.focusable) {
          this.cursor = index;
          return;
        }
      }
    }
  }
}

/**
 * Vertical layout - standard menu layout.
 */
// Gap between a right-justified label's end and the value column it's justified against
// (matches the original Options screen's hand-tuned label/slider alignment).
const LABEL_VALUE_GAP = 28;

export class VerticalLayout implements MenuLayout {
  startY: number;
  spacing: number;
  labelX: number;
  valueX: number | null;
  showCursor: boolean;
  cursorX: number;

  constructor(config: VerticalLayoutConfig = {}) {
    this.startY = config.startY ?? 32;
    this.spacing = config.spacing ?? 4;
    this.labelX = config.labelX ?? 16;
    this.valueX = config.valueX ?? null;
    this.showCursor = config.showCursor ?? true;
    this.cursorX = config.cursorX ?? 200;
  }

  draw(items: MenuItem[], focusedIndex: number): void {
    let y = this.startY;

    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      const focused = index === focusedIndex;

      // When a value column is configured, right-justify the label against it instead of
      // using a fixed left column, so values line up regardless of label length.
      const x = this.valueX !== null ? this.valueX - LABEL_VALUE_GAP - item.label.length * 8 : this.labelX;

      // Draw the item
      item.draw(x, y, focused, this.valueX ?? undefined);

      // Draw cursor for focused item
      if (focused && this.showCursor && item.focusable) {
        const cursorChar = 12 + ((Host.realtime * 4.0) & 1);
        M.DrawCharacter(this.cursorX, y, cursorChar);
      }

      y += item.getHeight() + this.spacing;
    }
  }

  hitTest(items: MenuItem[], _px: number, py: number): number | null {
    let y = this.startY;

    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      const height = item.getHeight();

      // The whole row is clickable, not just the glyphs under the label/value, so the hit box
      // spans the full row width regardless of where VerticalLayout placed the text -- only the
      // vertical band actually disambiguates one row from the next.
      if (item.focusable && py >= y && py < y + height) {
        return index;
      }

      y += height + this.spacing;
    }

    return null;
  }
}

/**
 * Image-based layout - for menus that use a single background image.
 */
export class ImageBasedLayout implements MenuLayout {
  backgroundPic: MenuPic | null;
  backgroundX: number;
  backgroundY: number;
  cursorX: number;
  cursorYBase: number;
  cursorYSpacing: number;

  constructor(config: ImageBasedLayoutConfig = {}) {
    console.assert(config.backgroundPic !== undefined, 'ImageBasedLayout requires a backgroundPic');
    this.backgroundPic = config.backgroundPic!;
    this.backgroundX = config.backgroundX ?? 72;
    this.backgroundY = config.backgroundY ?? 32;
    this.cursorX = config.cursorX ?? 54;
    this.cursorYBase = config.cursorYBase ?? 32;
    this.cursorYSpacing = config.cursorYSpacing ?? 20;
  }

  draw(items: MenuItem[], focusedIndex: number): void {
    // Draw background image
    if (this.backgroundPic) {
      M.DrawPic(this.backgroundX, this.backgroundY, this.backgroundPic);
    }

    // Draw animated cursor
    const dotFrame = Math.floor(Host.realtime * 10.0) % 6;
    const cursorY = this.cursorYBase + focusedIndex * this.cursorYSpacing;
    M.DrawPic(this.cursorX, cursorY, M.menudot[dotFrame]);

    // Items can still draw if needed (for custom elements)
    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      item.draw(0, 0, index === focusedIndex);
    }
  }

  hitTest(items: MenuItem[], _px: number, py: number): number | null {
    // Items have no individual geometry of their own here — hit-test the same fixed-height row
    // band the animated dot cursor is drawn at for each index.
    for (const [index, item] of items.entries()) {
      if (!item.visible || !item.focusable) {
        continue;
      }

      const rowY = this.cursorYBase + index * this.cursorYSpacing;
      if (py >= rowY - this.cursorYSpacing / 2 && py < rowY + this.cursorYSpacing / 2) {
        return index;
      }
    }

    return null;
  }
}

/**
 * List layout - for save/load game lists.
 */
export class ListLayout implements MenuLayout {
  startX: number;
  startY: number;
  spacing: number;
  cursorX: number;

  constructor(config: ListLayoutConfig = {}) {
    this.startX = config.startX ?? 16;
    this.startY = config.startY ?? 32;
    this.spacing = config.spacing ?? 8;
    this.cursorX = config.cursorX ?? 8;
  }

  draw(items: MenuItem[], focusedIndex: number): void {
    let y = this.startY;

    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      const focused = index === focusedIndex;

      // Draw the item
      item.draw(this.startX, y, focused);

      // Draw cursor for focused item
      if (focused && item.focusable) {
        const cursorChar = 12 + ((Host.realtime * 4.0) & 1);
        M.DrawCharacter(this.cursorX, y, cursorChar);
      }

      y += this.spacing;
    }
  }

  hitTest(items: MenuItem[], _px: number, py: number): number | null {
    let y = this.startY;

    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      if (item.focusable && py >= y && py < y + this.spacing) {
        return index;
      }

      y += this.spacing;
    }

    return null;
  }
}

/**
 * Grid layout - for multi-column layouts. The items fill the rows from left to right, and the arrow keys move in both
 * directions.
 */
export class GridLayout implements MenuLayout {
  columns: number;
  startX: number;
  startY: number;
  columnSpacing: number;
  rowSpacing: number;

  constructor(config: GridLayoutConfig = {}) {
    this.columns = config.columns ?? 2;
    this.startX = config.startX ?? 16;
    this.startY = config.startY ?? 32;
    this.columnSpacing = config.columnSpacing ?? 160;
    this.rowSpacing = config.rowSpacing ?? 8;
  }

  draw(items: MenuItem[], focusedIndex: number): void {
    for (const [index, item] of items.entries()) {
      if (!item.visible) {
        continue;
      }

      const focused = index === focusedIndex;
      const row = Math.floor(index / this.columns);
      const col = index % this.columns;

      const x = this.startX + col * this.columnSpacing;
      const y = this.startY + row * this.rowSpacing;

      item.draw(x, y, focused);
    }
  }

  hitTest(items: MenuItem[], px: number, py: number): number | null {
    for (const [index, item] of items.entries()) {
      if (!item.visible || !item.focusable) {
        continue;
      }

      const row = Math.floor(index / this.columns);
      const col = index % this.columns;

      const x = this.startX + col * this.columnSpacing;
      const y = this.startY + row * this.rowSpacing;

      if (px >= x && px < x + this.columnSpacing && py >= y && py < y + this.rowSpacing) {
        return index;
      }
    }

    return null;
  }

  /**
   * Moves within the row (Left, Right) or the column (Up, Down), wrapping at its ends and skipping what cannot be
   * focused and the empty cells of a last row that is not full.
   * @returns The index to move to, `focusedIndex` when nothing else in the row or column can be focused, or null for
   * any other key.
   */
  navigate(items: MenuItem[], focusedIndex: number, key: K): number | null {
    const rows = Math.ceil(items.length / this.columns);
    const row = Math.floor(focusedIndex / this.columns);
    const column = focusedIndex % this.columns;

    switch (key) {
      case K.LEFTARROW:
        return this.#findFocusable(items, focusedIndex, this.columns, (step) => row * this.columns + (column - step + this.columns) % this.columns);
      case K.RIGHTARROW:
        return this.#findFocusable(items, focusedIndex, this.columns, (step) => row * this.columns + (column + step) % this.columns);
      case K.UPARROW:
        return this.#findFocusable(items, focusedIndex, rows, (step) => ((row - step + rows) % rows) * this.columns + column);
      case K.DOWNARROW:
        return this.#findFocusable(items, focusedIndex, rows, (step) => ((row + step) % rows) * this.columns + column);
      default:
        return null;
    }
  }

  /**
   * @param cells How many cells the row or column has.
   * @param cellAt The index of the cell a number of steps away from the focused one.
   * @returns The index of the first item on the way that can be focused, `focusedIndex` when there is none.
   */
  #findFocusable(items: MenuItem[], focusedIndex: number, cells: number, cellAt: (step: number) => number): number {
    for (let step = 1; step < cells; step++) {
      const index = cellAt(step);
      const item = items[index] as MenuItem | undefined;

      if (item !== undefined && item.visible && item.focusable) {
        return index;
      }
    }

    return focusedIndex;
  }
}

interface DialogPageConfig extends MenuPageConfig {
  readonly getBackdrop?: () => MenuPage | null;
}

/**
 * A page drawn on top of whatever page was active when it was pushed (e.g. quit/alert dialogs),
 * replacing the previous recursive-draw-with-shared-state approach with an ordinary stack entry.
 */
export class DialogPage extends MenuPage {
  getBackdrop: () => MenuPage | null;

  constructor(config: DialogPageConfig = {}) {
    super(config);
    this.getBackdrop = config.getBackdrop ?? (() => null);
  }

  override draw(): void {
    this.getBackdrop()?.draw();
    super.draw();
  }
}

/**
 * A page where left/right arrows behave like up/down navigation (e.g. save/load slot lists).
 */
export class ListPage extends MenuPage {
  override handleInput(key: K): boolean {
    // Give the focused item first refusal on the original key before remapping navigation.
    const focused = this.items[this.cursor];
    if (focused && focused.handleInput(key)) {
      return true;
    }

    if (key === K.LEFTARROW) {
      return super.handleInput(K.UPARROW);
    }

    if (key === K.RIGHTARROW) {
      return super.handleInput(K.DOWNARROW);
    }

    return super.handleInput(key);
  }
}
