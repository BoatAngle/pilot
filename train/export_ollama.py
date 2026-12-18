"""Merge a LoRA adapter into Qwen4 and register it in Ollama as a new model.

Ollama (0.40) no longer loads LoRA adapters, but stores each tensor as its own content-addressed blob.
So the tuned model is a new manifest that reuses every unchanged blob and adds one new blob per
retrained tensor (same names, dtypes and quantization as the original):
  - bf16 tensors (full-attention q/k/v): W + scale * (A @ B)^T, exactly;
  - mxfp8 tensors (o_proj, linear-attention projections): dequantize, add, requantize to mxfp8.
Nothing existing is modified; `ollama rm <name>` removes the new model and its new blobs.

Usage: python export_ollama.py ADAPTER_DIR NAME[:TAG] [--base qwen4:latest] [--strength 1]
"""
import hashlib, json, os, shutil, struct, sys, tempfile
from pathlib import Path
import mlx.core as mx

OLLAMA = Path(os.path.expanduser("~/.ollama/models"))
MANIFESTS = OLLAMA / "manifests/registry.ollama.ai/library"


def blob_path(digest):
    return OLLAMA / "blobs" / digest.replace(":", "-")


def mlx_manifest(base):
    """The base model's MLX manifest (without the multi-runner list entries)."""
    name, tag = (base.split(":") + ["latest"])[:2]
    m = json.loads((MANIFESTS / name / tag).read_text())
    nested = [l for l in m["layers"] if l["mediaType"] == "application/vnd.docker.distribution.manifest.v2+json"]
    if nested:
        m = json.loads(blob_path(nested[0]["digest"]).read_text())
    assert m.get("runner") == "mlx", "base model is not an MLX-runner model"
    return m


def header(path):
    with open(path, "rb") as f:
        n = struct.unpack("<Q", f.read(8))[0]
        return json.loads(f.read(n))


DTYPES = {mx.bfloat16: "BF16", mx.uint32: "U32", mx.uint8: "U8", mx.float32: "F32"}


def write_safetensors(path, tensors, meta):
    """Same layout as Ollama's own blobs: optional __metadata__ first, then dtype/shape/data_offsets per
    tensor in insertion order, compact JSON padded with spaces to 8 bytes."""
    import numpy as np
    hdr, chunks, off = {}, [], 0
    if meta:
        hdr["__metadata__"] = meta
    for k, v in tensors.items():
        mx.eval(v)
        raw = np.array(v.view(mx.uint8) if v.dtype == mx.bfloat16 else v, copy=False).tobytes() if v.dtype != mx.bfloat16 else np.array(v.view(mx.uint16)).tobytes()
        hdr[k] = {"dtype": DTYPES[v.dtype], "shape": list(v.shape), "data_offsets": [off, off + len(raw)]}
        chunks.append(raw); off += len(raw)
    h = json.dumps(hdr, separators=(",", ":")).encode()
    h += b" " * ((8 - len(h) % 8) % 8)
    with open(path, "wb") as f:
        f.write(struct.pack("<Q", len(h))); f.write(h)
        for c in chunks: f.write(c)


def merged_tensor(src, tname, a, b, scale):
    """New tensors dict + metadata for one retrained weight."""
    h = header(src)
    meta = h.get("__metadata__", {}) or {}
    t = mx.load(str(src), format="safetensors")
    w = t[tname]
    delta = (scale * (a.astype(mx.float32) @ b.astype(mx.float32))).T  # (out, in)
    q = meta.get("quant_type")
    if q is None:
        assert w.dtype == mx.bfloat16, (tname, w.dtype)
        return {tname: (w.astype(mx.float32) + delta).astype(mx.bfloat16)}, meta
    if q == "mxfp8":
        full = mx.dequantize(w, t[tname + ".scale"], group_size=32, bits=8, mode="mxfp8").astype(mx.float32)
        wq, sc = mx.quantize((full + delta).astype(mx.bfloat16), group_size=32, bits=8, mode="mxfp8")
        assert wq.dtype == w.dtype and wq.shape == w.shape and sc.shape == t[tname + ".scale"].shape
        return {tname: wq, tname + ".scale": sc.astype(t[tname + ".scale"].dtype)}, meta
    raise ValueError(f"{tname}: unsupported quantization {q}")


def export(adapter_dir, name, base="qwen4:latest", strength=1.0):
    adapter_dir = Path(adapter_dir)
    cfg = json.loads((adapter_dir / "adapter_config.json").read_text())
    weights = mx.load(str(adapter_dir / "adapter.safetensors"))
    scale = cfg["alpha"] / cfg["rank"] * strength  # below 1 the model stays closer to the original: less sure of what it practised, better at what it didn't
    m = mlx_manifest(base)
    by_name = {l.get("name"): l for l in m["layers"] if l["mediaType"] == "application/vnd.ollama.image.tensor"}
    modules = sorted({k.rsplit(".", 1)[0] for k in weights})
    changed = 0
    tmp = Path(tempfile.mkdtemp(prefix="pilot-export-"))
    try:
        for mod in modules:
            tname = "model." + mod.replace("language_model.model.", "language_model.") + ".weight"
            layer = by_name[tname]
            tensors, meta = merged_tensor(blob_path(layer["digest"]), tname, weights[mod + ".lora_a"], weights[mod + ".lora_b"], scale)
            out = tmp / "t.safetensors"
            write_safetensors(out, tensors, meta)
            data = out.read_bytes()
            digest = "sha256:" + hashlib.sha256(data).hexdigest()
            if digest != layer["digest"]:
                changed += 1
                dst = blob_path(digest)
                if not dst.exists():
                    shutil.copyfile(out, dst)
            layer["digest"], layer["size"] = digest, len(data)
        nm, tag = (name.split(":") + ["latest"])[:2]
        (MANIFESTS / nm).mkdir(parents=True, exist_ok=True)
        (MANIFESTS / nm / tag).write_text(json.dumps(m, separators=(",", ":")))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"registered {nm}:{tag}: {len(modules)} retrained tensors, {changed} differ from {base}")
    return changed


if __name__ == "__main__":
    opt = lambda k, d: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
    export(sys.argv[1], sys.argv[2], opt("--base", "qwen4:latest"), float(opt("--strength", "1")))
