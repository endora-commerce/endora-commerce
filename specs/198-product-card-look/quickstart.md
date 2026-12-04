# Quickstart: verify feature 198 by hand

Prerequisites: `pnpm run build:packages`, `pnpm run dev`; admin on :3002, storefront on :3000.

## Product card (US1, US2)

1. In the admin, open a CMS page, add **Product slider** with a manual source of 4+ products,
   card style **Showcase**, short description under the name.
2. Set: Rounded corners **None**; Image ratio base **70:100** (160:229 is outside the 1–100 range of a custom ratio), tablet **1:1**; Hover zoom **on**;
   Card title size **Custom 24 px**, weight **Bold**; Text padding **Custom** 16 px; Read-more
   alignment **Right**, icon **Plus**, weight **Medium**; Short description colour **Text**.
3. Publish and open the page at 375, 768, 1024 and 1440 px: square corners, portrait then square
   frames, inset image, 24 px bold name, black description, "More +" on the right, zoom on hover
   and on keyboard focus.
4. Add a **Product grid** with the same options — same result.
5. Clear every option — both blocks look as on `master`.

## Caption alignment (US3)

1. Add **Carousel** with 4 **Carousel image** slides, captions bottom-left, two of them long enough
   to wrap to two lines.
2. Turn **Align captions** on for desktop only.
3. At 1440 px the captions' first lines start at the same height; a 3-line caption ends in "…".
   At 375 px nothing is shortened and captions look as before.
4. Switch the carousel to **Grid** — captions still line up at desktop.
