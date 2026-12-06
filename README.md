# llistacompra

A small static web app to tick products from a supermarket checklist and send
the resulting shopping list over WhatsApp. Available in English, Catalan and
Spanish.

**Live site: <https://joseper.github.io/llistacompra/>**

- Specification: [SPEC.md](SPEC.md)
- Handover notes: [HANDOVER.md](HANDOVER.md)
- Pre-prod theme preview: <https://joseper.github.io/llistacompra/preprod/>
- Default product list: [`data/products.json`](data/products.json). Edit it and push to change the products new users start with (existing users keep their saved list until they press "Restore defaults").

## Run locally

The app loads its data with `fetch`, so it must be served over HTTP:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Tests

```sh
npm test
```

Runs the unit tests of the pure logic with Node's built-in test runner (no
dependencies to install).

## Deploy

GitHub Pages serves the `main` branch root. Every push to `main` publishes
the site within a minute or two.
