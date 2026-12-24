#Name: stockings.zs
#Author: Oceanside

print("Initializing 'stockings.zs'...");

val sock = <stevescarts:modulecomponents:56>;
val stuffedSock = <stevescarts:modulecomponents:57>;
val redWool = <minecraft:wool:14>;

	#Steve's Carts loads its own Sock recipe only at Christmas, and its Christmas switch is always off
recipes.addShaped("oceanside_sock", sock,
	[
		[redWool, redWool, <minecraft:cookie>],
		[redWool, redWool, <minecraft:milk_bucket>],
		[redWool, redWool, redWool]
	]
);

	#Fill a Sock with a diamond
recipes.addShapeless("oceanside_stuffed_sock", stuffedSock, [sock, <minecraft:diamond>]);

	#Open a Stuffed Sock: the diamond comes out and the Sock stays in the grid
recipes.addShapeless("oceanside_open_sock", <minecraft:diamond>, [stuffedSock.transformReplace(sock)]);

sock.addTooltip(format.red("Put a diamond in it for whoever wakes up first."));
stuffedSock.addTooltip(format.gold("There is something in the toe. Open it on a crafting table."));

print("Initialized 'stockings.zs'");
