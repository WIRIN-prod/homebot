# Sandboxes that run under Docker

**Status: research and tests from 28 December 2026. For one job in each sandbox it was looked at again on 29 December: see section 7 of `2026-12-29-app-and-server-design.md`. E2B no longer needs a cluster.** Kata, gVisor, nerdbox and plain Docker were run on GitHub's machines with Docker 29.10.2, as our server has virtualization switched off. The other rows are from the projects' own pages. The tests are on the branch `homebot/sandbox-trials`, which is never to be merged as a whole.

## Result

| | Docker Sandboxes (`sbx` 0.57) | Kata 4.5.0 |
|---|---|---|
| Licence | **Proprietary.** The package says so itself. Docker's terms allow internal use only and no passing on; the one exception is for Docker images. Only its SDKs and some helpers are open | **Apache 2.0.** Free to use, change and sell with. The Linux kernel and QEMU it brings are GPL: Homebot's installer should download Kata from its own releases, or we must offer their source too |
| Runs without an account | No. `create`, `run` and even `ls` answer "not signed in to Docker" | Yes |
| For Homebot | **Cannot be used.** What it does once signed in was not tried | **Can be used** |

### Kata and gVisor in our own tests

| | Plain Docker | gVisor | Kata, Go version | Kata, Rust version |
|---|---|---|---|---|
| Homebot's workspace suite: fence, limits, sleep, terminals, files, escapes | One check fails: at the process limit nothing more can be started inside | One check fails: a program that eats all memory ends the whole sandbox | **All pass** | **All pass** |
| Claude, Codex, OpenCode through cuts and restarts, 18 checks, stand-in model | Pass | Pass | Pass | Pass |
| One chat's greed: memory, many programs, files, fork bomb | Pass | Many programs at once killed the sandbox | Pass | Pass |
| Fork bomb stopped after | 2 to 4 s | 13 to 22 s | 1 to 4 s | 1 to 5 s |
| Homebot's own build, 2.5 GB limit | 38 s | Stopped by our watcher at 2.7 GB | 67 s | 52 s |
| Network there at the first moment, 40 starts | 40 | 40 | **25** | 40 |
| Ready after | 0.2 s | 0.1 s | 3 s | 3 s |
| Memory of an idle sandbox | about 0 | 10 MB | 275 MB | 175 MB |
| 3000 small files on a volume | 0.2 to 0.5 s | 0.5 s | 4 to 5 s | 5 s |

The machines had different processors, and each was itself a virtual machine. So times are only rough, and Kata may start faster on a real server.

What Kata needs from us:

1. **The Rust version.** Kata calls the Go version deprecated, and its network sometimes comes a moment after the program.
2. **A process limit for the user, not the container.** Docker's `--pids-limit` does nothing inside Kata: 1000 programs started with a limit of 128. The limit for each user that we already use under gVisor holds. That change is on the trial branch, in `agents/workspaces.js`.
3. **Our own name server setting.** Docker's names for containers do not work inside Kata, nor inside gVisor. Homebot already sets its own.
4. **`/dev/kvm`**, about 3 s to wake, and memory for each sandbox awake.

## What we need

`docker run --runtime=...` with our own Debian image, a lasting volume, our own network fence, memory limits, `docker exec`, and Claude, Codex and OpenCode at work inside for hours.

## Runtimes: they plug into Docker

| | Wall between agent and server | Needs `/dev/kvm` | With Docker 29 | For us |
|---|---|---|---|---|
| **gVisor** | Its own kernel, as a program | No | Yes, tested | See above. Weak: limits between programs *inside* one sandbox are not enforced |
| **Kata 4.5** | A virtual machine | Yes | Broken until 2026: no network (fixed 3 April), would not start (fixed 21 May) | See above. Its own automatic Docker test only starts a container and opens one connection, so our suite must run on each new version |
| **RunCVM 1.8** | A virtual machine | Yes | Yes: its tests run on the newest Docker, and on each major version from 26 | Best stated Docker fit of the virtual machines. But a small project with one main developer, written mostly in shell. Not a base for enterprises |
| **urunc 0.8** | A virtual machine | Yes | Shown in its guide | Made mainly for single-purpose images; small community |
| **krun** (crun with libkrun) | A virtual machine | Yes | Documented for Podman | `exec` into a running one is still an open request. Rules it out |
| **nerdbox 0.2** (Apache 2.0) | A virtual machine; `sbx` is built on it | Yes | Tested: no container starts (`unshare: Invalid argument`) | Calls itself experimental. Worth another look in a year |
| **Sysbox 0.7** | The server's own kernel, better separated | No | Works in part: open issues with Docker 28+, `docker cp` and hanging hosts | Says itself that it isolates less than a virtual machine. Made for Docker inside Docker |

## Whole products: they replace our Runner

| | What | For us |
|---|---|---|
| **OpenSandbox 1.3** (Apache 2.0) | A server that starts sandboxes on Docker or Kubernetes, on runc, gVisor or Kata | Closest to our design, even with keys added outside the sandbox. But that part and its outgoing network rules refuse gVisor; on Docker, pausing does not free memory. Good to learn from |
| **Docker Sandboxes** (`sbx`) | Docker's own small virtual machines for agents | Proprietary, see above |
| **microsandbox 0.8** | Small virtual machines started from a program | Needs KVM, does not use Docker, calls itself beta |
| **E2B** | Firecracker machines | Needs a cluster of its own (Nomad, Consul) |
| **Daytona** | | Public repository archived |

## Recommendation

1. **Kata's Rust version as standard, on Docker and on Kubernetes.** This is what the owner had chosen. An earlier version of this page preferred gVisor on Docker, because Kata had not been tested then.
2. **gVisor only where there is no `/dev/kvm`**, with the note at setup that one greedy program can end its whole sandbox.
3. **Not Docker Sandboxes.**

Not tested yet: a long run over days, upgrading Kata under running sandboxes, Kata on Kubernetes, real models, and a real server without a virtual machine around it.

## Sources

[Docker Sandboxes: licence file](https://github.com/docker/sbx-releases/blob/main/LICENSE) ·
[Docker's terms](https://www.docker.com/legal/docker-subscription-service-agreement/) ·
[Kata: licence](https://github.com/kata-containers/kata-containers/blob/main/LICENSE) ·
[Kata with Docker: guide](https://github.com/kata-containers/kata-containers/blob/main/docs/how-to/how-to-use-kata-with-docker.md) ·
[nerdbox](https://github.com/containerd/nerdbox) ·
[Kata: no network with Docker 26+](https://github.com/kata-containers/kata-containers/pull/12754) ·
[Kata: fails to start on Docker 29](https://github.com/kata-containers/kata-containers/issues/13080) ·
[Kata's Docker test](https://github.com/kata-containers/kata-containers/blob/main/tests/integration/docker/gha-run.sh) ·
[gVisor compatibility](https://gvisor.dev/docs/user_guide/compatibility/) ·
[RunCVM](https://github.com/newsnowlabs/runcvm) ·
[urunc](https://github.com/urunc-dev/urunc) ·
[krun: exec missing](https://github.com/containers/crun/issues/2090) ·
[Sysbox](https://github.com/nestybox/sysbox) ·
[OpenSandbox runtimes](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/guides/secure-container.md) ·
[OpenSandbox pause](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/guides/pause-resume.md) ·
[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/install/) ·
[microsandbox](https://github.com/superradcompany/microsandbox) ·
[Self-hosting E2B and Daytona](https://www.vaquill.ai/blog/open-source-sandboxes-for-ai-agents).
gVisor measurements: the branch `homebot/worker-trials`.
