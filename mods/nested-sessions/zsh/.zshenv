_share_zsh=$ZDOTDIR
_share_user=${HERDR_SHARE_ZDOTDIR:-$HOME}
_share_dir=$HERDR_SHARE_DIR
unset HERDR_SHARE_ZDOTDIR HERDR_SHARE_DIR
ZDOTDIR=$_share_user
[[ -f "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"
_share_user=$ZDOTDIR
ZDOTDIR=$_share_zsh
