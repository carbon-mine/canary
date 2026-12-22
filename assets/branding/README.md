# canary artwork

**tuft** is the canary icon. Use the [SVG master](canary-tuft.svg) for editing and the [200 px PNG](canary-tuft.png) for the GitHub App badge. Set the badge background to `#19252B`. Keep the space around the feathers when cropping.

## Reproduce the PNG

In a temporary Python 3.12 virtual environment, run these commands from this directory. The exporter renders at six times the target size before downsampling.

```sh
python -m pip install resvg-py==0.5.0 Pillow==12.2.0
python -c "import io, resvg_py; from PIL import Image; Image.open(io.BytesIO(resvg_py.svg_to_bytes(svg_path='canary-tuft.svg', width=1200, height=1200))).convert('RGBA').resize((200,200), Image.Resampling.LANCZOS).save('canary-tuft.png')"
```
