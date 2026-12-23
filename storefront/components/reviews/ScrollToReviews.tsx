'use client';

import { useEffect } from 'react';

/**
 * A link to `#reviews` from a list is followed before the streamed section is in the page, so it ends
 * at the top. Once the section is there, this goes to it, unless the reader has scrolled meanwhile.
 */
export function ScrollToReviews(): null {
  useEffect(() => {
    if (window.location.hash === '#reviews' && window.scrollY === 0) document.getElementById('reviews')?.scrollIntoView();
  }, []);
  return null;
}
