// Wraps the theme's navbar item types with the one this site adds: `custom-latestRelease`
// (`docusaurus.config.js`).
import ComponentTypes from '@theme-original/NavbarItem/ComponentTypes';

import LatestReleaseNavbarItem from '@site/src/components/LatestReleaseNavbarItem';

export default {
  ...ComponentTypes,
  'custom-latestRelease': LatestReleaseNavbarItem,
};
