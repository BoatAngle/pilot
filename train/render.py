"""Exactly what Ollama 0.40's qwen4 renderer feeds the model with think:false.

Verified with /api/chat "_debug_render_only" on 2026-12-15:
<|im_start|>system\nReasoning effort is set to off.<|im_end|>\n<|im_start|>system\n{sys}<|im_end|>\n
<|im_start|>user\n{u}<|im_end|>\n<|im_start|>assistant\n<think></think>{a}<|im_end|>\n ... <|im_start|>assistant\n<think></think>
"""
S, E = "<|im_start|>", "<|im_end|>"
EFFORT = f"{S}system\nReasoning effort is set to off.{E}\n"
GEN = f"{S}assistant\n<think></think>"


def segments(messages):
    """Yield (text, is_target) pieces. Assistant replies (plus their <|im_end|>) are targets, unless marked
    "train": false (kept as context only, e.g. a step that changed nothing)."""
    yield EFFORT, False
    for m in messages:
        if m["role"] == "assistant":
            yield GEN, False
            yield m["content"] + E, m.get("train", True)
            yield "\n", False
        else:
            yield f"{S}{m['role']}\n{m['content']}{E}\n", False


def render(messages, add_generation_prompt=True):
    text = "".join(t for t, _ in segments(messages))
    return text + (GEN if add_generation_prompt else "")
