module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 21.0"

  name               = var.cluster_name
  kubernetes_version = var.cluster_version

  create_iam_role = false
  iam_role_arn    = var.lab_role_arn

  vpc_id     = var.vpc_id
  subnet_ids = var.private_subnet_ids

  enable_cluster_creator_admin_permissions = false
  endpoint_private_access                  = true
  create_kms_key                           = false
  encryption_config                        = null
  enable_irsa                              = false

  compute_config = {
    enabled = false
  }

  addons = {
    coredns                = {}
    kube-proxy             = {}
    eks-pod-identity-agent = {}
    vpc-cni = {
      before_compute = true
      configuration_values = jsonencode({
        env = {
          ENABLE_PREFIX_DELEGATION = "true"
          WARM_PREFIX_TARGET       = "1"
        }
      })
    }
    aws-ebs-csi-driver = {}
  }

  eks_managed_node_groups = {
    general = {
      name           = "${var.cluster_name}-nodes"
      ami_type       = "BOTTLEROCKET_x86_64"
      instance_types = ["t3.large"]

      min_size     = 1
      max_size     = 2
      desired_size = 1

      bootstrap_extra_args = <<-EOT
        [settings.kubernetes]
        max-pods = 110
      EOT
      metadata_options = {
        http_endpoint               = "enabled"
        http_tokens                 = "required"
        http_put_response_hop_limit = 2
      }

      subnet_ids = var.private_subnet_ids

      create_iam_role = false
      iam_role_arn    = var.lab_role_arn
    }
  }

  tags = var.tags
}
moved {
  from = module.eks.aws_eks_addon.this["vpc-cni"]
  to   = module.eks.aws_eks_addon.before_compute["vpc-cni"]
}
