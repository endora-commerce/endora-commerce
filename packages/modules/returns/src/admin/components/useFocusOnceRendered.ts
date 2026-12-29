import { useEffect, useRef } from 'react';

type Target = () => HTMLElement | null;

/**
 * Focuses an element that a state change is about to render, such as an error message. Ask before
 * setting that state: the focus moves after the render that brings the element, however late it comes.
 * A single `requestAnimationFrame` can run before that render, and then finds nothing to focus.
 */
export function useFocusOnceRendered(): (target: Target) => void {
  const wanted = useRef<Target | null>(null);
  useEffect(() => {
    const element = wanted.current?.();
    if (!element) return;
    wanted.current = null;
    element.focus();
  });
  return (target) => {
    wanted.current = target;
  };
}
