// The npm page shows the repository README. Its relative links only work on GitHub, so make them absolute.
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');
writeFileSync(
  new URL('packages/thulir/README.md', root),
  readme
    .replaceAll('](./', '](https://github.com/sedhupathi-dev/thulir/blob/main/')
    // Images need the file itself, not GitHub's page about it
    .replaceAll('src="./', 'src="https://raw.githubusercontent.com/sedhupathi-dev/thulir/main/'),
);
