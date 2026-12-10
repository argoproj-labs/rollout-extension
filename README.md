# Rollout Extension

The project introduces the Argo Rollout dashboard into the Argo CD Web UI.

During a canary step without traffic routing, **Actual Weight** is the percentage of
available replicas belonging to the canary, not a measurement of request traffic.
The extension reads the rollout's ReplicaSets through the Argo CD resource API to
obtain their available replica counts. If those requests fail, the weight shows
**Unavailable**. A rollout with no current canary step shows **100**, as in the
Rollouts CLI.

![image](https://user-images.githubusercontent.com/426437/136460261-00d3dc31-ad20-4044-a7be-091803b8678f.png)

## Compatibility

Starting with `v0.4.0`, this extension requires **Argo CD v3.5 or later**. For Argo CD versions earlier than v3.5, use extension version `v0.3.x`.

| Rollout Extension | Argo CD       |
| ----------------- | ------------- |
| `v0.4.0`+         | `v3.5`+       |
| `v0.3.x`          | `< v3.5`      |

## Install UI extension

To install the extension use the [argocd-extension-installer](https://github.com/argoproj-labs/argocd-extension-installer) init container which runs during the startup of the argocd server.
The init container downloads and extracts the JS file to `/tmp/extensions`. The argocd interface mounts the external JS file within the rollout resource.

The examples below install `v0.4.2`, which requires Argo CD v3.5 or later. On an earlier Argo CD version, replace `v0.4.2` in `EXTENSION_URL` with `v0.3.7`, the last `v0.3.x` release (see [Compatibility](#compatibility)).


### Kustomize Patch

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: argocd-server
spec:
  template:
    spec:
      initContainers:
        - name: rollout-extension
          image: quay.io/argoprojlabs/argocd-extension-installer:v0.0.8
          env:
          - name: EXTENSION_URL
            value: https://github.com/argoproj-labs/rollout-extension/releases/download/v0.4.2/extension.tar
          volumeMounts:
            - name: extensions
              mountPath: /tmp/extensions/
          securityContext:
            runAsUser: 1000
            allowPrivilegeEscalation: false
      containers:
        - name: argocd-server
          volumeMounts:
            - name: extensions
              mountPath: /tmp/extensions/
      volumes:
        - name: extensions
          emptyDir: {}
```

### Helm Values

#### Using `server.extensions`

```yaml
server:
  extensions:
    enabled: true
    extensionList:
      - name: rollout-extension
        env:
          - name: EXTENSION_URL
            value: https://github.com/argoproj-labs/rollout-extension/releases/download/v0.4.2/extension.tar
```

#### Using `server.initContainers`, `server.volumeMounts`, and `server.volumes` directly

```yaml
server:
  initContainers:
    - name: rollout-extension
      image: quay.io/argoprojlabs/argocd-extension-installer:v0.0.8
      env:
      - name: EXTENSION_URL
        value: https://github.com/argoproj-labs/rollout-extension/releases/download/v0.4.2/extension.tar
      volumeMounts:
        - name: extensions
          mountPath: /tmp/extensions/
      securityContext:
        runAsUser: 1000
        allowPrivilegeEscalation: false
  volumeMounts:
    - name: extensions
      mountPath: /tmp/extensions/
  volumes:
    - name: extensions
      emptyDir: {}
```

### Using an image volume

Starting with `v0.4.3`, each release is also published as an OCI image, `ghcr.io/argoproj-labs/rollout-extension:<release tag>`. The image holds the unpacked contents of `extension.tar`, so you can mount it straight into argocd-server as an [image volume](https://kubernetes.io/docs/tasks/configure-pod-container/image-volumes/) with no init container. You can also mirror, pin by digest and scan it like any other image. Image volumes need the Kubernetes `ImageVolume` feature and a container runtime that supports it.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: argocd-server
spec:
  template:
    spec:
      containers:
        - name: argocd-server
          volumeMounts:
            - name: extensions
              mountPath: /tmp/extensions/
      volumes:
        - name: extensions
          image:
            reference: ghcr.io/argoproj-labs/rollout-extension:v0.4.3
            pullPolicy: IfNotPresent
```

The images are signed with [cosign](https://github.com/sigstore/cosign) keyless signing. To verify one:

```shell
cosign verify ghcr.io/argoproj-labs/rollout-extension:v0.4.3 \
  --certificate-identity-regexp 'https://github.com/argoproj-labs/rollout-extension/.github/workflows/release.yaml@.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```
