"""ComfyUI custom node. Request the same idle cleanup as POST /free."""
import logging

from comfy_execution.cache_provider import CacheProvider, register_cache_provider
from server import PromptServer

NODE_CLASS_MAPPINGS = {}


class ReleaseAfterPrompt(CacheProvider):
    # Subscribe to execution lifecycle only. Never copy or retain node outputs.
    def should_cache(self, context, value=None):
        return False

    async def on_lookup(self, context):
        return None

    async def on_store(self, context, value):
        pass

    def on_prompt_end(self, prompt_id):
        # The worker consumes these flags only once no workflow is running
        # and the queue has drained. Its normal GC path clears CUDA caches.
        queue = PromptServer.instance.prompt_queue
        queue.set_flag("unload_models", True)
        queue.set_flag("free_memory", True)
        logging.info("Marveen: idle cleanup requested for %s", prompt_id)


register_cache_provider(ReleaseAfterPrompt())
