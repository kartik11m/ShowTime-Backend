export const classics=['hands','grid','boxes','four','take']

export function setupClassic(mode,players,keys,gridSize=3){
 if(!Array.isArray(players)||players.length!==2||players[0]===players[1]||!players.every(k=>keys.includes(k)))
   return 'Choose two different room members.'
 if(![3,5,7].includes(gridSize))return 'Invalid board size.'
 const n=mode==='boxes'?gridSize:3
 const size={grid:9,boxes:2*n*(n+1),four:42}[mode]||0
 return {players,gridSize:n,step:0,active:0,board:Array(size).fill(0),remaining:21,
   boxes:Array(n*n).fill(0),hands:{},deadline:null}
}

function finish(game,winner){
 game.done=true
 game.result=winner||'tie'
 if(winner){
   game.points[winner]=150
   game.scores[winner]=(game.scores[winner]||0)+150
   if(game.scores[winner]>=game.target) game.winners=[winner]
 }
 return game
}

function line(board,index,width,length){
 for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]]){
   const cells=[index]
   for(const direction of [-1,1]){
     let x=index%width,y=Math.floor(index/width)
     while(true){
       x+=direction*dx
       y+=direction*dy
       const next=y*width+x
       if(x<0||x>=width||board[next]!==board[index]) break
       cells.push(next)
     }
   }
   if(cells.length>=length) return cells
 }
}

export function moveClassic(game,{action,value,step},key){
 const {players,board,mode,active,hands,boxes}=game
 if(action!=='move'||!players.includes(key)||!Number.isInteger(value)) return 'Invalid move.'
 if(mode==='hands'){
   if(hands[key]!==undefined||value<0||value>2) return 'Choice already locked or invalid.'
   hands[key]=value
   const [a,b]=players.map(k=>hands[k])
   if(a===undefined||b===undefined) return game
   return finish(game,a===b?null:players[(a-b+3)%3===1?0:1])
 }
 if(players[active]!==key||step!==game.step) return 'Wait for your turn.'
 let again=false
 if(mode==='take'){
   if(value<1||value>3||value>game.remaining) return 'Invalid count.'
   game.remaining-=value
   if(!game.remaining) return finish(game,key)
 }else{
   let index=value
   if(mode==='four'){
     if(value<0||value>6) return 'Invalid column.'
     while(index+7<42&&!board[index+7]) index+=7
   }
   if(board[index]!==0) return 'Pick an open space.'
   board[index]=active+1
   if(mode==='boxes'){
     // Horizontal edges first, then vertical edges.
     const n=game.gridSize||3, horizontal=n*(n+1)
     for(let i=0;i<n*n;i++){
       const row=Math.floor(i/n),col=i%n,top=row*n+col,left=horizontal+row*(n+1)+col
       if(!boxes[i]&&board[top]&&board[top+n]&&board[left]&&board[left+1]){
         boxes[i]=active+1
         again=true
       }
     }
     if(boxes.every(Boolean)){
       const first=boxes.filter(n=>n===1).length,second=boxes.length-first
       return finish(game,first===second?null:players[first>second?0:1])
     }
   }else{
     const cells=mode==='grid'?line(board,index,3,3):line(board,index,7,4)
     if(cells){
       game.line=cells
       return finish(game,key)
     }
     if(board.every(Boolean)) return finish(game,null)
   }
 }
 if(!again) game.active=1-active
 game.step++
 return game
}
