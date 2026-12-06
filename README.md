# llistacompra

A small static web app to tick products from a supermarket checklist and send
the resulting shopping list over WhatsApp. Available in English, Catalan and
Spanish.

Status: specification stage. See [SPEC.md](SPEC.md).

- Default product list: [`data/products.json`](data/products.json)
- Live site (once built): <https://josepER.github.io/llistacompra/>

## Run locally

The app loads its data with `fetch`, so it must be served over HTTP:

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.
