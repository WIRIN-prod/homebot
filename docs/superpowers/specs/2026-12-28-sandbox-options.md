# Sandboxes that run under Docker

**Status: research from 28 December 2026. It changes no decision; the recommendation at the end waits for the owner.** Only gVisor has been tried on our server. The rest is from the projects' own pages, issues and test files.

## What we need

`docker run --runtime=...` with our own Debian image, a lasting volume, our own network fence, memory limits, `docker exec`, and Claude, Codex and OpenCode at work inside for hours.

## Runtimes: they plug into Docker

| | Wall between agent and server | Needs `/dev/kvm` | With Docker 29 | For us |
|---|---|---|---|---|
| **gVisor** | Its own kernel, as a program | No | Yes, tried here on 29.8.2 | Storage, fence and all three agents passed. Weak: limits between programs *inside* one sandbox are not enforced, so our own watcher does it; a fork bomb took 14 to 30 s to stop |
| **Kata 4.5** | A virtual machine | Yes | Broken until 2026: no network (fixed 3 April), would not start (fixed 21 May) | Strongest wall of the mature ones. Its automatic Docker test only starts a container and opens one connection, so our trial is still needed |
| **RunCVM 1.8** | A virtual machine | Yes | Yes: its tests run on the newest Docker, and on each major version from 26 | Best stated Docker fit of the virtual machines. But a small project with one main developer, written mostly in shell. Not a base for enterprises |
| **urunc 0.8** | A virtual machine | Yes | Shown in its guide | Made mainly for single-purpose images; small community |
| **krun** (crun with libkrun) | A virtual machine | Yes | Documented for Podman | `exec` into a running one is still an open request. Rules it out |
| **Sysbox 0.7** | The server's own kernel, better separated | No | Works in part: open issues with Docker 28+, `docker cp` and hanging hosts | Says itself that it isolates less than a virtual machine. Made for Docker inside Docker |

## Whole products: they replace our Runner

| | What | For us |
|---|---|---|
| **OpenSandbox 1.3** (Apache 2.0) | A server that starts sandboxes on Docker or Kubernetes, on runc, gVisor or Kata | Closest to our design, even with keys added outside the sandbox. But that part and its outgoing network rules refuse gVisor; on Docker, pausing does not free memory. Good to learn from |
| **Docker Sandboxes** (`sbx`) | Docker's own small virtual machines for agents | Needs KVM and a Docker sign-in; separate from Docker Engine. We found no way to run it as part of a self-hosted server |
| **microsandbox 0.8** | Small virtual machines started from a program | Needs KVM, does not use Docker, calls itself beta |
| **E2B** | Firecracker machines | Needs a cluster of its own (Nomad, Consul) |
| **Daytona** | | Public repository archived |

## Recommendation

1. **Docker Compose: gVisor as standard.** It is the only strong choice that needs no BIOS setting or special server, and the only one proven here with our agents.
2. **Kubernetes: Kata as standard.** That is where it is mature, and enterprises can choose machines for it. gVisor where they cannot.
3. **Kata on Docker: a setting**, offered when `/dev/kvm` exists and once our trial has passed.
4. Runner needs only the runtime's name for this, so there is no second Runner.

The price: a homelab gets a wall made of software instead of a virtual machine, and our own watcher stays necessary.

## Sources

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
