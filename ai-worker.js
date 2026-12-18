// Dedicated module worker. Creating the worker alone downloads no model or runtime.
const DIST = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/';
const MODEL = 'HuggingFaceTB/SmolLM2-135M-Instruct';
const REVISION = '12fd25f77366fa6b3b4b768ec3050bf629380bac';
const MODEL_ROOT = 'https://huggingface.co/' + MODEL + '/resolve/' + REVISION + '/';
const INPUT_TOKENS = 1024;
const OUTPUT_TOKENS = 112;
let generator;
let loading = false;
let answering = false;

function emit(type, text) {
  self.postMessage(text ? { type, text } : { type });
}

// Only the initial download may use fetch. No cookies, referrers, request
// bodies or caller-provided headers go to the model or runtime hosts.
const download = self.fetch.bind(self);
self.fetch = async (input, options = {}) => {
  const url = new URL(input.url || input, self.location.href);
  const method = options.method || input.method || 'GET';
  if (!loading || !['GET', 'HEAD'].includes(method) ||
      !(url.href.startsWith(MODEL_ROOT) || url.href.startsWith(DIST))) {
    throw new Error('Only model downloads are allowed.');
  }
  return download(url, { method, credentials: 'omit', referrerPolicy: 'no-referrer',
                         signal: options.signal || input.signal });
};

async function load() {
  if (generator) return emit('ready');
  if (loading) return;
  loading = true;
  let percent = -1;
  try {
    emit('progress', 'Starting the on-device AI runtime…');
    const { env, pipeline } = await import(DIST + 'transformers.min.js');
    env.allowLocalModels = false;
    env.backends.onnx.wasm.wasmPaths = DIST;
    env.backends.onnx.wasm.numThreads = 1; // No cross-origin isolation required.
    env.backends.onnx.wasm.proxy = false;
    emit('progress', 'Loading SmolLM2. The first download is about 160 MB.');
    generator = await pipeline('text-generation', MODEL, {
      revision: REVISION, device: 'wasm', dtype: 'q8',
      progress_callback(event) {
        if (!loading || !event.file?.endsWith('.onnx')) return;
        if (event.status === 'done') {
          emit('progress', 'Preparing the model on this device…');
        } else if (event.status === 'progress' && Number.isFinite(event.progress)) {
          const next = Math.min(100, Math.floor(event.progress));
          if (next > percent) {
            percent = next;
            emit('progress', 'Loading model weights · ' + next + '%');
          }
        }
      }
    });
    emit('ready');
  } catch {
    emit('error', 'The model could not load. Check your connection and available memory, then try again.');
  } finally {
    loading = false;
  }
}

function context(messages) {
  if (!Array.isArray(messages) || messages.at(-1)?.role !== 'user') return null;
  const system = messages[0]?.role === 'system' ? [messages[0]] : [];
  const turns = messages.slice(Math.max(system.length, messages.length - 13));
  while (turns[0]?.role === 'assistant') turns.shift();
  const chat = [...system, ...turns].map(({ role, content }) => ({
    role, content: typeof content === 'string' ? content.trim() : ''
  }));
  if (chat.some(({ role, content }, i) => !content || content.length > 8192 ||
      (i < system.length ? role !== 'system' : !['user', 'assistant'].includes(role)))) return null;

  // Drop older turns as complete pairs. Never silently cut the current question.
  while (generator.tokenizer.apply_chat_template(chat, {
    tokenize: true, return_tensor: false, add_generation_prompt: true
  }).length > INPUT_TOKENS) {
    if (chat.length <= system.length + 1) return null;
    chat.splice(system.length, 1);
    while (chat[system.length]?.role === 'assistant') chat.splice(system.length, 1);
  }
  return chat;
}

async function ask(messages) {
  if (!generator) return emit('error', 'Load the on-device model first.');
  if (answering) return emit('error', 'Please wait for the current reply.');
  answering = true;
  try {
    const chat = context(messages);
    if (!chat) return emit('error', 'Please send a shorter text question.');
    const result = await generator(chat, {
      max_new_tokens: OUTPUT_TOKENS, do_sample: false, repetition_penalty: 1.1
    });
    const reply = result[0]?.generated_text?.at(-1);
    if (reply?.role !== 'assistant' || typeof reply.content !== 'string' || !reply.content.trim()) {
      return emit('error', 'No answer was generated. Try rephrasing the question.');
    }
    emit('answer', reply.content.trim());
  } catch {
    emit('error', 'This device could not finish the reply. Try a shorter question or reload the model.');
  } finally {
    answering = false;
  }
}

self.onmessage = ({ data }) => {
  if (data?.type === 'load') return load();
  if (data?.type === 'ask') return ask(data.messages);
  emit('error', 'Unknown model request.');
};
