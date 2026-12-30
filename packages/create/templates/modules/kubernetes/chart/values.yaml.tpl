# Values of the Helm chart of {{LOWER_NAME}}. Keep the ones of a deployment in a file of its own:
# helm upgrade --install {{LOWER_NAME}} ./chart -f values.production.yaml

# Image of the application, built from the Dockerfile and pushed to a registry the cluster pulls from
image:
  repository: {{LOWER_NAME}}
  tag: latest
  pullPolicy: IfNotPresent

# Secrets of the registries the image is pulled from
imagePullSecrets: []

# Instances of the application
replicaCount: 1

# Environment variables of every instance, kept in a ConfigMap: the ones the .env file gives the application in
# development, as far as the deployment needs them
env:
  NODE_ENV: prod

# Secret environment variables of every instance, kept in a Secret of the release. Never commit their values: pass
# them with --set or in a values file kept out of the repository, or name a Secret managed outside the chart below
secrets: {}

# Name of a Secret managed outside the chart holding them instead: the secrets above are then ignored
existingSecret: ""

# How an instance stops, in seconds: one serving requests keeps serving for the delay, while the cluster stops sending
# it requests (app.shutdownDelay), then every instance has the timeout to finish what it runs (app.shutdownTimeout)
shutdown:
  delay: 5
  timeout: 10

# Port of the health listener the probes reach in an instance without a server (healthCheck.port)
health:
  port: 9000

# Volumes of the directories the application writes on its disk, one per path. A volume is mounted by the instances
# of one node, so keep one replica while they are enabled, unless the storage class offers ReadWriteMany
persistence:
  enabled: false
  size: 1Gi
  storageClassName: ""
  accessMode: ReadWriteOnce
  paths:
    - storage

# User of the instances, the unprivileged one of the image
podSecurityContext:
  runAsNonRoot: true
  runAsUser: 1000
  runAsGroup: 1000
  fsGroup: 1000

# CPU and memory of an instance
resources: {}

# Annotations of the instances
podAnnotations: {}
