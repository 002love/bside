import { Component, type ReactNode, type RefObject } from 'react';

interface Props {
  isLeaving: boolean;
  /** The element that leaves. Its offset parent must not change its size meanwhile. */
  elRef: RefObject<HTMLElement | null>;
  children: ReactNode;
}

type Place = Record<'top' | 'left' | 'width', string>;

/**
 * Keeps an element where it was while it leaves, so that the next one can have its room at once.
 *
 * `AnimatePresence` can do this too (`popLayout`), but it writes a `<style>` into the page for every
 * element that leaves. When that one goes, WebKit paints the whole page again, everything behind the
 * lyrics included, which took two frames of 200 ms for every line of a song.
 *
 * A class, because only those can look at the page right before React changes it.
 */
export class LeaveInPlace extends Component<Props> {
  getSnapshotBeforeUpdate(before: Props): Place | null {
    const el = this.props.elRef.current;
    if (!el || before.isLeaving || !this.props.isLeaving) return null;
    // Not `offsetWidth`, which is rounded: with less room the words could break in other places.
    return { top: `${el.offsetTop}px`, left: `${el.offsetLeft}px`, width: getComputedStyle(el).width };
  }

  componentDidUpdate(before: Props, _state: unknown, place: Place | null) {
    const el = this.props.elRef.current;
    if (!el || before.isLeaving === this.props.isLeaving) return;
    Object.assign(
      el.style,
      place ? { position: 'absolute', ...place } : { position: '', top: '', left: '', width: '' },
    );
  }

  render() {
    return this.props.children;
  }
}
