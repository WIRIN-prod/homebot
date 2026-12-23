# Python runs this at every start in the app image; it does something only in the processes that run flows.
import os

if os.environ.get("HOMEBOT_RECORD_FLOWS"):
    import record_flows

    record_flows.install()
