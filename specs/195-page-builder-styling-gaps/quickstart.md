# Quickstart: verifying feature 195 by hand

Preconditions: `pnpm run build:packages`, `pnpm run dev`, a channel with a CMS page you can edit.
Admin is on :3002, the storefront on :3000.

## 1. Custom CSS and the hero height cap (US1, SC-004, SC-005)

1. Add a `cms.Hero` with an image above the content (ratio about 3.35:1) and a title.
2. Settings → **Advanced** → **Custom CSS**:

   ```css
   @media (min-width: 768px) {
     --cmsc-hero-media-max-h: max(200px, 96svh - 21rem);
   }
   ```

3. Save and open the page in a 1536 × 730 window (DevTools device toolbar). The image is about
   365 px tall, cropped around its focal point, and the title is visible without scrolling.
4. At 1920 × 1080 and 1440 × 900 the image is its natural height.
5. Copy the text into a hero on another page. The result is the same.
6. Try each of these and save; each is refused with a message naming it: `background:url(x.png)`,
   `@import "x.css";`, `} body { display:none } x {`, `a{color:red`, `content:"<"`.

## 2. Reveal (US2)

1. On a hero at the top of the page: reveal **Words rise**, targets **Body only**, desktop only.
2. Reload at 1440 px: the body's words rise in one after another; the title and statement are
   static from the first paint.
3. Move the hero below a tall section: the body animates only when scrolled to.
4. Enable *Emulate prefers-reduced-motion: reduce*, or narrow to 800 px: nothing animates.
5. Disable JavaScript: all text is visible.
6. In the editor canvas nothing animates.

## 3. Social circles (US3)

1. `cms.Social`, layout **Icons in circles**, circle colour white, icon colour black.
2. Hover and Tab through the icons: the circle turns primary, the icon on-primary, and the focus
   ring is visible.
3. In another social block on the old layout, nothing changed.

## 4. Signup button and brand hover (US4)

1. `newsletter.Signup`, Button: secondary / outline / large, in both placements, with an icon.
2. Brand → Buttons → Hover: **Invert**. Hover a solid page-builder button: white fill, coloured
   label and border. Submit the signup: while busy, hovering changes nothing.

## 5. Read-more label (US5)

1. `cms.CarouselImage` with a read-more label: set the label colour to the primary token. The label
   and its icon are primary; the caption is not.
