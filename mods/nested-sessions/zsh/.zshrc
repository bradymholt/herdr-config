# /etc/zshrc has already pointed HISTFILE at this folder.
[[ "$HISTFILE" == "$_share_zsh/.zsh_history" ]] && HISTFILE="$_share_user/.zsh_history"
ZDOTDIR=$_share_user
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
_share_user=$ZDOTDIR
[[ "$ZDOTDIR" == "$HOME" ]] && unset ZDOTDIR

zmodload zsh/datetime
_share_log=$_share_dir/$HC_TERMINAL_ID.log
(umask 077; mkdir -p "$_share_dir"; : > "$_share_log"; rm -f "$_share_log.told")

# A command typed after a space is left out, as it can be from history.
_share_preexec() {
  local line=${1:-$2}
  [[ "$line" == ' '* || ! -f "$_share_log" ]] && return
  _share_id=$EPOCHREALTIME
  print -r -- "start $_share_id $(print -rn -- "$line" | base64 | tr -d '\n')" >> "$_share_log"
}
_share_precmd() {
  local code=$?
  if [[ -n "$_share_id" ]]; then
    print -r -- "end $_share_id $code" >> "$_share_log"
    _share_id=
  elif [[ -z "$_share_ready" ]]; then
    print -r -- ready >> "$_share_log"
  fi
  _share_ready=1
  return $code
}
preexec_functions+=(_share_preexec)
precmd_functions=(_share_precmd $precmd_functions)
