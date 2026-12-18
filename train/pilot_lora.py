"""LoRA fine-tuning of Ollama's Qwen4 (read straight from its blobs) on Pilot conversations, in MLX.

Data: JSONL, one conversation per line: {"messages": [{"role": "system"|"user"|"assistant", "content": ...}]}.
Every assistant message is a training target; it is rendered exactly as Ollama renders it (see render.py).

Usage:
  python pilot_lora.py --data data/train.jsonl --out adapters/v1 [--val data/val.jsonl]
         [--rank 16] [--alpha 32] [--lr 1e-4] [--epochs 2] [--top-layers 40] [--accum 4] [--max-tokens 12000]
Then: python export_ollama.py adapters/v1 qwen4-pilot:v1
"""
import argparse, json, math, random, sys, time
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import qwen4_ollama_loader as L

L.install()
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from mlx.utils import tree_flatten
from mlx_vlm import load
import mlx_vlm.models.qwen4_exp.qsa_kernel as Q
from mlx_vlm.models.qwen4_exp.language import Qwen4ExpDecoderLayer as DecoderLayer
from render import segments

MODEL_DIR = str(__import__("pathlib").Path(__file__).resolve().parents[2] / "mlx" / "qwen4")
TARGETS = {"self_attn": ["q_proj", "k_proj", "v_proj", "o_proj"], "linear_attn": ["in_proj_qkv", "in_proj_z", "out_proj"]}


class LoRA(nn.Module):
    def __init__(self, base, r, alpha):
        super().__init__()
        out_dims, packed = base.weight.shape
        in_dims = packed * 32 // base.bits if hasattr(base, "bits") else packed
        self.base, self.scale = base, alpha / r
        b = 1 / math.sqrt(in_dims)
        self.lora_a = mx.random.uniform(-b, b, (in_dims, r))
        self.lora_b = mx.zeros((r, out_dims))

    def __call__(self, x):
        y = self.base(x)
        z = (x @ self.lora_a.astype(x.dtype)) @ self.lora_b.astype(x.dtype)
        return y + (self.scale * z).astype(y.dtype)


def patch_for_training():
    """Differentiable paths. Layers in training mode use plain-op gated delta (model code checks
    .training) and dense Qwen Sparse Attention; frozen layers keep the fast inference kernels."""
    _plan = Q.select_qsa_execution_plan
    Q.select_qsa_execution_plan = lambda *a, **k: Q.QSAExecutionPlan.DENSE_UNSUPPORTED if TRAIN_CTX["dense"] else _plan(*a, **k)
    # Routing/selection indices (MoE experts, QSA blocks) are integers: never differentiate through them.
    for name in ("argpartition", "argsort"):
        f = getattr(mx, name)
        setattr(mx, name, (lambda f: (lambda *a, **k: mx.stop_gradient(f(*a, **k))))(f))
    orig = DecoderLayer.__call__

    def call(self, hidden, inputs, mask=None, cache=None, position_ids=None):
        if getattr(self, "_cut", False):  # first trained layer: no gradient flows below it
            hidden = mx.stop_gradient(hidden)
        if not self.training:
            TRAIN_CTX["dense"] = False
            return orig(self, hidden, inputs, mask=mask, cache=cache, position_ids=position_ids)
        TRAIN_CTX["dense"] = True

        def inner(params, h):  # recompute this layer during backward instead of storing activations
            self.update(params)
            return orig(self, h, inputs, mask=mask, cache=cache, position_ids=position_ids)
        return mx.checkpoint(inner)(self.trainable_parameters(), hidden)

    DecoderLayer.__call__ = call


TRAIN_CTX = {"dense": False}


def load_model(rank, alpha, top_layers):
    model, processor = load(MODEL_DIR)
    model.freeze()
    layers = model.language_model.model.layers
    cut = len(layers) - top_layers
    for i, layer in enumerate(layers):
        if i < cut:
            continue
        for blk, names in TARGETS.items():
            if hasattr(layer, blk):
                mod = getattr(layer, blk)
                for nm in names:
                    setattr(mod, nm, LoRA(getattr(mod, nm), rank, alpha))
    model.train(False)
    for i, layer in enumerate(layers):
        layer.train(i >= cut)
        layer._cut = i == cut and cut > 0
    return model, processor


def encode(tok, messages):
    ids, mask = [], []
    for text, tgt in segments(messages):
        t = tok.encode(text, add_special_tokens=False)
        ids += t
        mask += [tgt] * len(t)
    return ids, mask


def loss_fn(model, ids, mask):
    LM = model.language_model
    n = ids.shape[1]
    pos = mx.broadcast_to(mx.arange(n, dtype=mx.int32)[None, None, :], (3, 1, n))
    logits = LM(ids, inputs_embeds=LM.model.embed_tokens(ids), position_ids=pos).logits
    ce = nn.losses.cross_entropy(logits[:, :-1].astype(mx.float32), ids[:, 1:], reduction="none")
    m = mask[:, 1:].astype(mx.float32)
    return (ce * m).sum() / mx.maximum(m.sum(), 1), m.sum()


PAD_ID = 248044  # <|endoftext|>
BUCKET = 512


def read(path, tok, max_tokens):
    """Pad each conversation at the end to a multiple of BUCKET tokens (masked out). Causal attention means
    padding after the last target changes nothing, and a few fixed lengths stop the model's compiled
    kernels from recompiling for every new length."""
    out, skipped = [], 0
    for line in open(path):
        ex = json.loads(line)
        ids, mask = encode(tok, ex["messages"])
        if len(ids) > max_tokens or not any(mask):
            skipped += 1
            continue
        pad = -len(ids) % BUCKET
        out.append((ids + [PAD_ID] * pad, mask + [False] * pad))
    return out, skipped


def evaluate(model, data):
    model_states = [l.training for l in model.language_model.model.layers]
    tot, n = 0.0, 0
    for ids, mask in data:
        l, k = loss_fn(model, mx.array([ids]), mx.array([mask]))
        tot += l.item() * k.item(); n += k.item()
    return tot / max(n, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True); ap.add_argument("--val"); ap.add_argument("--out", required=True)
    ap.add_argument("--rank", type=int, default=16); ap.add_argument("--alpha", type=float, default=32)
    ap.add_argument("--lr", type=float, default=1e-4); ap.add_argument("--epochs", type=float, default=2)
    ap.add_argument("--top-layers", type=int, default=40); ap.add_argument("--accum", type=int, default=4)
    ap.add_argument("--max-tokens", type=int, default=12000); ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args()
    mx.random.seed(a.seed); random.seed(a.seed)
    patch_for_training()
    model, processor = load_model(a.rank, a.alpha, a.top_layers)
    tok = processor.tokenizer
    train, sk = read(a.data, tok, a.max_tokens)
    val, _ = read(a.val, tok, a.max_tokens) if a.val else ([], 0)
    n_params = sum(v.size for _, v in tree_flatten(model.trainable_parameters()))
    print(f"LoRA r={a.rank} on top {a.top_layers} layers: {n_params/1e6:.1f}M params; {len(train)} train convs ({sk} skipped), {len(val)} val; "
          f"{sum(len(i) for i, _ in train)/1e3:.0f}K tokens, {sum(sum(m) for _, m in train)/1e3:.1f}K target tokens", flush=True)
    updates = max(1, int(len(train) * a.epochs / a.accum))
    warm = min(20, updates // 10 + 1)
    sched = optim.join_schedules([optim.linear_schedule(a.lr / 20, a.lr, warm), optim.cosine_decay(a.lr, updates - warm, a.lr / 10)], [warm])
    opt = optim.AdamW(learning_rate=sched, weight_decay=0.0)
    vg = nn.value_and_grad(model, lambda m, i, k: loss_fn(m, i, k)[0])
    if val:
        print(f"val loss before: {evaluate(model, val):.4f}", flush=True)
    order = []
    while len(order) < updates * a.accum:
        idx = list(range(len(train))); random.shuffle(idx); order += idx
    t0, tok_seen, acc, run_loss = time.perf_counter(), 0, None, []
    for u in range(updates):
        for j in range(a.accum):
            ids, mask = train[order[u * a.accum + j]]
            loss, g = vg(model, mx.array([ids]), mx.array([mask]))
            acc = g if acc is None else nn.utils.tree_map(lambda x, y: x + y, acc, g)
            mx.eval(loss, acc)
            run_loss.append(loss.item()); tok_seen += len(ids)
        opt.update(model, nn.utils.tree_map(lambda x: x / a.accum, acc))
        mx.eval(model.trainable_parameters(), opt.state)
        acc = None
        if (u + 1) % 10 == 0 or u == updates - 1:
            dt = time.perf_counter() - t0
            print(f"update {u+1}/{updates} loss {sum(run_loss)/len(run_loss):.4f} lr {sched(opt.step).item():.2e} "
                  f"{tok_seen/dt:.0f} tok/s, {dt/60:.1f} min, peak {mx.get_peak_memory()/1e9:.0f} GB", flush=True)
            run_loss = []
    if val:
        print(f"val loss after: {evaluate(model, val):.4f}", flush=True)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    weights = {k: v for k, v in tree_flatten(model.trainable_parameters())}
    mx.save_safetensors(str(out / "adapter.safetensors"), weights)
    (out / "adapter_config.json").write_text(json.dumps({"rank": a.rank, "alpha": a.alpha, "top_layers": a.top_layers, "targets": TARGETS,
        "data": a.data, "epochs": a.epochs, "lr": a.lr, "conversations": len(train)}, indent=1))
    print(f"saved {out}", flush=True)


if __name__ == "__main__":
    main()
