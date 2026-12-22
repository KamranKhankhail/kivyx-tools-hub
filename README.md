# ToolsHub

[ToolsHub](https://toolshub.kivyx.com) brings PDF, image and everyday utilities into one searchable directory.

## Run locally

Use Node 22 and npm:

```sh
npm ci
npm run dev
```

Open <http://localhost:3000/tools>. The dev and production build scripts prepare the browser assets for the PDF workspace.

## Browser regression checks

The non-deploying **Browser checks** workflow runs on pull requests and pushes to main. It builds from the lockfile, serves the production build on loopback and runs synthetic tests. It does not use production credentials or test customer files.

From a clean checkout on Node 22 and Python 3.12:

```sh
npm ci
npm run build
python -m venv .venv
source .venv/bin/activate
python -m pip install -r tests/browser-requirements.txt
python -m playwright install --with-deps chromium webkit
bash tests/run-browser-checks.sh
```

See [release checks](tests/README.md) for coverage, manual checks and production verification.
