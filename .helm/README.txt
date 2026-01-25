helm install github-runner .helm/ \
  --namespace github-runner \
  --set image.repository=tamfrost/gh-runner \
  --set image.tag=latest \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=dspdf.sys.utv \
  --set ingress.hosts[0].paths[0].path=/ghrunners \
  --set ingress.hosts[0].paths[0].pathType=Prefix \
  --set envFrom[0].secretRef.name=github-runner-secrets