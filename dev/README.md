# dev/ · solo para desarrollo

La web **no usa nada de esta carpeta**. Sirve para regenerar los datos de referencia.

- `referencia-python/engine.py` y `metrics.py`: motor CAE en Python (la versión del servidor local
  anterior), con sumas exactamente redondeadas (`math.fsum`) para que el port JavaScript pueda
  coincidir bit a bit.
- `make_fixtures.py`: ejecuta 6 casos con la referencia Python y escribe `tests/fixtures/parity.json`.
- `make_demo.py`: genera `js/demo-data.js` (3 años de velas 1H simuladas, semilla 7).

```
pip install numpy pandas
python dev/make_fixtures.py
node tests/parity.test.mjs
```
