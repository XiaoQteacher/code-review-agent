import core

from core import registry_target, used_directly, unused_import_target

registry = {}
registry["handler"] = registry_target

_direct = used_directly()
_via_getattr = getattr(core, "getattr_target")
